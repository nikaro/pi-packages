import {
  agentLoop,
  type AgentContext,
  type AgentLoopConfig,
  type AgentTool,
} from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { Static } from "typebox";
import { makeReflection, observationLine, type Observation, type Reflection } from "../store.ts";
import { AGENT_LOOP_MAX_TOKENS, AGENT_LOOP_TIMEOUT_MS, boundedMaxTokens } from "../model-budget.ts";
import { joinOrEmpty, truncateRecordContent } from "../serialize.ts";
import { observationLineTokenCount } from "../tokens.ts";
import { REFLECTOR_SYSTEM } from "./reflector-prompt.ts";
import {
  resolveWorkerStreamSimple,
  type StreamableModelRegistry,
  type WorkerStreamSimple,
} from "./worker-stream.ts";

// ==== Observation pool metrics ====

export type ObservationPoolMetrics = {
  observationTokens: number;
  targetTokens: number;
  tokensOverTarget: number;
  maxDropsAllowed: number;
  overTarget: boolean;
};

export function observationPoolMetrics(
  observations: readonly Observation[],
  targetTokens: number,
): ObservationPoolMetrics {
  const observationTokens = observations.reduce(
    (sum, observation) => sum + observationLineTokenCount(observation),
    0,
  );
  const tokensOverTarget = Math.max(0, observationTokens - targetTokens);
  let maxDropsAllowed = 0;
  if (tokensOverTarget > 0 && observations.length > 0 && observationTokens > 0) {
    const averageObservationTokens = observationTokens / observations.length;
    const estimatedDrops = Math.ceil(tokensOverTarget / averageObservationTokens);
    maxDropsAllowed = Math.min(observations.length, Math.max(1, estimatedDrops));
  }
  return {
    observationTokens,
    targetTokens,
    tokensOverTarget,
    maxDropsAllowed,
    overTarget: tokensOverTarget > 0,
  };
}

// ==== Reflection coverage tiers ====

export const REFLECTION_COVERAGE_TIERS = ["none", "partial", "strong"] as const;
export type ReflectionCoverageTier = (typeof REFLECTION_COVERAGE_TIERS)[number];

function reflectionCoverageTierForCount(count: number): ReflectionCoverageTier {
  if (count <= 0) return "none";
  if (count === 1) return "partial";
  return "strong";
}

/** Coverage tier per observation id: how many current reflections cite it. */
function reflectionCoverageMap(
  observations: readonly Observation[],
  reflections: readonly Reflection[],
): Map<string, ReflectionCoverageTier> {
  const counts = new Map<string, number>();
  for (const reflection of reflections) {
    for (const id of new Set(reflection.supportingObservationIds))
      counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return new Map(
    observations.map((observation) => [
      observation.id,
      reflectionCoverageTierForCount(counts.get(observation.id) ?? 0),
    ]),
  );
}

export function observationToReflectorLine(
  observation: Observation,
  coverage: ReflectionCoverageTier,
): string {
  return `${observationLine(observation)} [coverage: ${coverage}]`;
}

// ==== Agent loop ====

export interface RunReflectorArgs {
  model: Model<any>;
  apiKey?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  reflections: Reflection[];
  observations: Observation[];
  /** Hard upper bound on dropped observations this run; 0 disables pruning. */
  maxDropsAllowed: number;
  signal?: AbortSignal;
  agentLoop?: typeof agentLoop;
  maxTurns?: number;
  /** Maximum output tokens for the loop (defaults to {@link AGENT_LOOP_MAX_TOKENS}). */
  maxOutputTokens?: number;
  thinkingLevel?: ModelThinkingLevel;
  modelRegistry?: StreamableModelRegistry;
  streamSimple?: WorkerStreamSimple;
  /** Receives every assistant message the loop produces, for usage accounting. */
  onUsage?: (message: AssistantMessage) => void;
}

export type ReflectorResult = {
  reflections: Reflection[];
  droppedObservationIds: string[];
};

const RecordReflectionsSchema = Type.Object({
  reflections: Type.Array(
    Type.Object({
      content: Type.String({ minLength: 1 }),
      supportingObservationIds: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
    }),
    {
      description:
        "New durable reflections with supporting observation ids. Omit when only dropping.",
    },
  ),
  dropObservationIds: Type.Optional(
    Type.Array(Type.String({ minLength: 1 }), {
      description:
        "Ids of active observations whose durable meaning is fully captured elsewhere and " +
        "which are safe to remove from active memory. Omit when nothing is safe to drop.",
    }),
  ),
});

type RecordReflectionsArgs = Static<typeof RecordReflectionsSchema>;

export function normalizeSupportingObservationIds(
  supportingObservationIds: readonly string[] | undefined,
  allowedObservationIds: readonly string[],
): string[] | undefined {
  if (!supportingObservationIds || supportingObservationIds.length === 0) return undefined;
  const allowedOrder = new Map<string, number>();
  for (let i = 0; i < allowedObservationIds.length; i++) {
    if (!allowedOrder.has(allowedObservationIds[i])) allowedOrder.set(allowedObservationIds[i], i);
  }

  const seen = new Set<string>();
  for (const id of supportingObservationIds) {
    if (!allowedOrder.has(id)) return undefined;
    seen.add(id);
  }
  if (seen.size === 0) return undefined;
  return Array.from(seen).sort((a, b) => (allowedOrder.get(a) ?? 0) - (allowedOrder.get(b) ?? 0));
}

function normalizeReflectionContent(content: string): string | undefined {
  const normalized = truncateRecordContent(content.trim());
  if (!normalized || /[\r\n]/.test(normalized)) return undefined;
  return normalized;
}

export async function runReflector(args: RunReflectorArgs): Promise<ReflectorResult> {
  const { model, apiKey, headers, env, reflections, observations, signal, maxDropsAllowed } = args;
  if (observations.length === 0) return { reflections: [], droppedObservationIds: [] };

  const coverageById = reflectionCoverageMap(observations, reflections);

  const allowedObservationIds = observations.map((observation) => observation.id);
  const existingReflectionIds = new Set(reflections.map((reflection) => reflection.id));
  const accumulated = new Map<string, Reflection>();
  const droppedIds = new Set<string>();

  const recordReflections: AgentTool<typeof RecordReflectionsSchema> = {
    name: "record_reflections",
    label: "Record reflections",
    description:
      "Record new durable reflections with supporting observation ids, and optionally list " +
      "active observations that are now redundant or superseded and safe to drop.",
    parameters: RecordReflectionsSchema,
    execute: async (_id, params: RecordReflectionsArgs) => {
      let added = 0;
      let duplicates = 0;
      let rejected = 0;
      for (const proposal of params.reflections ?? []) {
        const content = normalizeReflectionContent(proposal.content);
        const supportingObservationIds = normalizeSupportingObservationIds(
          proposal.supportingObservationIds,
          allowedObservationIds,
        );
        if (!content || !supportingObservationIds) {
          rejected++;
          continue;
        }
        const reflection = makeReflection({ content, supportingObservationIds });
        if (existingReflectionIds.has(reflection.id) || accumulated.has(reflection.id)) {
          duplicates++;
          continue;
        }
        accumulated.set(reflection.id, reflection);
        added++;
      }
      let dropped = 0;
      // The prompt's drop cap is enforced here too: the model must not be
      // able to prune past the configured hard bound.
      for (const id of params.dropObservationIds ?? []) {
        if (droppedIds.size >= maxDropsAllowed) break;
        if (!allowedObservationIds.includes(id) || droppedIds.has(id)) continue;
        droppedIds.add(id);
        dropped++;
      }
      return {
        content: [
          {
            type: "text",
            text: `Recorded ${added} reflection${added === 1 ? "" : "s"} (${duplicates} duplicate${duplicates === 1 ? "" : "s"}, ${rejected} rejected); marked ${dropped} observation${dropped === 1 ? "" : "s"} for dropping.`,
          },
        ],
        details: { added, duplicates, rejected, dropped },
      };
    },
  };

  const poolTokens = observations.reduce(
    (sum, observation) => sum + observationLineTokenCount(observation),
    0,
  );
  const poolLine =
    maxDropsAllowed > 0
      ? `Active observation pool: ~${poolTokens.toLocaleString()} rendered tokens (target exceeded). Maximum drops allowed this run: ${maxDropsAllowed}.`
      : `Active observation pool: ~${poolTokens.toLocaleString()} rendered tokens, within its target. Only reflect; do not drop.`;

  const userText = `CURRENT REFLECTIONS:
${joinOrEmpty(reflections.map((reflection) => `[${reflection.id}] ${reflection.content}`))}

CURRENT OBSERVATIONS:
${joinOrEmpty(observations.map((observation) => observationToReflectorLine(observation, coverageById.get(observation.id) ?? "none")))}

${poolLine}

Crystallize any missing durable facts or patterns into new reflections, and drop only the observations that are clearly safe to remove. If nothing is stable enough to reflect and nothing is safe to drop, do not call the tool.`;
  const prompts: Message[] = [
    { role: "user", content: [{ type: "text", text: userText }], timestamp: Date.now() },
  ];
  const context: AgentContext = {
    messages: [{ role: "system", content: REFLECTOR_SYSTEM, timestamp: Date.now() }],
    tools: [recordReflections as AgentTool<any>],
  };
  const reasoning = (model as { reasoning?: unknown }).reasoning;
  const thinkingLevel = args.thinkingLevel ?? "low";
  const effectiveMaxTurns = args.maxTurns && args.maxTurns > 0 ? args.maxTurns : undefined;
  let turnCount = 0;
  const config: AgentLoopConfig = {
    model,
    apiKey,
    headers,
    env,
    maxTokens: boundedMaxTokens(model, args.maxOutputTokens ?? AGENT_LOOP_MAX_TOKENS),
    timeoutMs: AGENT_LOOP_TIMEOUT_MS,
    convertToLlm: (msgs) => msgs as Message[],
    toolExecution: "sequential",
    ...(reasoning && thinkingLevel !== "off" ? { reasoning: thinkingLevel } : {}),
    ...(effectiveMaxTurns !== undefined
      ? {
          finishTurn: (turn) => {
            if (turn.message.stopReason === "error" || turn.message.stopReason === "aborted")
              return;
            return ++turnCount >= effectiveMaxTurns ? { action: "end" } : undefined;
          },
        }
      : {}),
  };

  const loop = args.agentLoop ?? agentLoop;
  const stream = loop(
    prompts,
    context,
    config,
    signal,
    resolveWorkerStreamSimple(model, args.modelRegistry, args.streamSimple),
  );
  for await (const event of stream) {
    // Drain events; the tool's execute already collects records.
    const message = (event as { message?: AssistantMessage }).message;
    if (message?.role === "assistant") args.onUsage?.(message);
  }
  await stream.result();
  return {
    reflections: Array.from(accumulated.values()),
    droppedObservationIds: Array.from(droppedIds),
  };
}
