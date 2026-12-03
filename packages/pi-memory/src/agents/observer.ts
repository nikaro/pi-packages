import {
  agentLoop,
  type AgentContext,
  type AgentLoopConfig,
  type AgentTool,
} from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { Static } from "typebox";
import { makeObservation, type Observation, type Relevance } from "../store.ts";
import { observationLine } from "../store.ts";
import { AGENT_LOOP_MAX_TOKENS, AGENT_LOOP_TIMEOUT_MS, boundedMaxTokens } from "../model-budget.ts";
import { joinOrEmpty, nowTimestamp, truncateRecordContent } from "../serialize.ts";
import { OBSERVER_SYSTEM } from "./observer-prompt.ts";
import {
  resolveWorkerStreamSimple,
  type StreamableModelRegistry,
  type WorkerStreamSimple,
} from "./worker-stream.ts";

interface RunObserverArgs {
  model: Model<any>;
  apiKey?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  priorReflections: string[];
  priorObservations: string[];
  chunk: string;
  allowedSourceEntryIds: string[];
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

const RelevanceSchema = Type.Union([
  Type.Literal("low"),
  Type.Literal("medium"),
  Type.Literal("high"),
  Type.Literal("critical"),
]);

export const OBSERVATION_TIMESTAMP_PATTERN = "^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}$";

const RecordObservationsSchema = Type.Object({
  observations: Type.Array(
    Type.Object({
      timestamp: Type.String({
        pattern: OBSERVATION_TIMESTAMP_PATTERN,
        description: "Observation time in local 'YYYY-MM-DD HH:MM' format.",
      }),
      content: Type.String({
        minLength: 1,
        description: "Single-line plain prose. No markdown, no tags, no embedded timestamp.",
      }),
      relevance: RelevanceSchema,
      sourceEntryIds: Type.Array(Type.String({ minLength: 1 }), {
        minItems: 1,
        description:
          "Exact source entry ids from the chunk that directly support this observation. " +
          "Use only ids shown in '[Source entry id: ...]' labels; never invent ids.",
      }),
    }),
    {
      description: "Batch of new observations. May be empty only if the tool is not called at all.",
    },
  ),
});

type RecordObservationsArgs = Static<typeof RecordObservationsSchema>;

/**
 * Thrown when the observer's model call dies mid-run (`stopReason` "error" or
 * "aborted") without recording anything. agent-core returns such runs
 * normally, so without this error the caller cannot tell a real failure from
 * a deliberate "nothing to record" result.
 */
export class ObserverStreamError extends Error {
  readonly stopReason: string;
  constructor(stopReason: string, errorMessage?: string) {
    super(
      `observer stream ended with stopReason "${stopReason}"${errorMessage ? `: ${errorMessage}` : ""}`,
    );
    this.name = "ObserverStreamError";
    this.stopReason = stopReason;
  }
}

export function normalizeSourceEntryIds(
  sourceEntryIds: readonly string[] | undefined,
  allowedSourceEntryIds: readonly string[],
): string[] | undefined {
  if (!sourceEntryIds || sourceEntryIds.length === 0) return undefined;
  const allowedOrder = new Map<string, number>();
  for (let i = 0; i < allowedSourceEntryIds.length; i++)
    allowedOrder.set(allowedSourceEntryIds[i], i);

  const seen = new Set<string>();
  for (const id of sourceEntryIds) {
    if (!allowedOrder.has(id)) return undefined;
    seen.add(id);
  }
  if (seen.size === 0) return undefined;
  return Array.from(seen).sort((a, b) => (allowedOrder.get(a) ?? 0) - (allowedOrder.get(b) ?? 0));
}

export async function runObserver(args: RunObserverArgs): Promise<Observation[] | undefined> {
  const {
    model,
    apiKey,
    headers,
    env,
    priorReflections,
    priorObservations,
    chunk,
    allowedSourceEntryIds,
    signal,
  } = args;
  const conversation = chunk.trim();
  if (!conversation) return undefined;

  const accumulated = new Map<string, Observation>();

  const recordObservations: AgentTool<typeof RecordObservationsSchema> = {
    name: "record_observations",
    label: "Record observations",
    description:
      "Record a batch of new observations distilled from the conversation chunk. " +
      "Call this multiple times as you work through the chunk. Stop calling when coverage is complete, " +
      "then emit a short plain-text confirmation to end the run.",
    parameters: RecordObservationsSchema,
    execute: async (_id, params: RecordObservationsArgs) => {
      let added = 0;
      let duplicates = 0;
      let rejected = 0;
      for (const obs of params.observations) {
        const sourceEntryIds = normalizeSourceEntryIds(obs.sourceEntryIds, allowedSourceEntryIds);
        if (!sourceEntryIds) {
          rejected++;
          continue;
        }
        const content = truncateRecordContent(obs.content);
        const observation = makeObservation({
          content,
          timestamp: obs.timestamp,
          relevance: obs.relevance as Relevance,
          sourceEntryIds,
        });
        if (accumulated.has(observation.id)) {
          duplicates++;
          continue;
        }
        accumulated.set(observation.id, observation);
        added++;
      }
      const rejectedPart =
        rejected > 0
          ? ` ${rejected} observation${rejected === 1 ? "" : "s"} rejected for missing or invalid sourceEntryIds.`
          : "";
      const ack =
        `Recorded ${added} new observation${added === 1 ? "" : "s"} ` +
        (duplicates > 0
          ? `(${duplicates} duplicate${duplicates === 1 ? "" : "s"} skipped).`
          : ".") +
        rejectedPart +
        ` Total so far this run: ${accumulated.size}. ` +
        `Continue if the chunk still has uncovered content; otherwise stop calling the tool and emit a short plain-text confirmation.`;
      return {
        content: [{ type: "text", text: ack }],
        details: { added, duplicates, rejected, total: accumulated.size },
      };
    },
  };

  const now = nowTimestamp();
  const userText = `Current local time: ${now}

CURRENT REFLECTIONS:
${joinOrEmpty(priorReflections)}

CURRENT OBSERVATIONS:
${joinOrEmpty(priorObservations)}

Compress the following new conversation chunk into observations by calling record_observations one or more times. Do not restate facts already present in current reflections or current observations. Prefer inline conversation timestamps when assigning times; fall back to the current local time above only if no message timestamp applies. Stop calling the tool and reply with a short plain-text confirmation once the chunk is fully covered.

NEW CONVERSATION CHUNK:
${conversation}`;

  const prompts: Message[] = [
    {
      role: "user",
      content: [{ type: "text", text: userText }],
      timestamp: Date.now(),
    },
  ];

  const context: AgentContext = {
    messages: [{ role: "system", content: OBSERVER_SYSTEM, timestamp: Date.now() }],
    tools: [recordObservations as AgentTool<any>],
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
            turnCount++;
            return turnCount >= effectiveMaxTurns ? { action: "end" } : undefined;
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
  let streamError: { stopReason: string; errorMessage?: string } | undefined;
  for await (const event of stream) {
    // Drain the events; the tool's execute already collects the records.
    // Also watch for a stream that died mid-run, so it can be reported as a
    // failure instead of looking like an empty result.
    const message = (event as { message?: AssistantMessage }).message;
    if (message?.role === "assistant") args.onUsage?.(message);
    if (
      message?.role === "assistant" &&
      (message.stopReason === "error" || message.stopReason === "aborted")
    ) {
      streamError = { stopReason: message.stopReason, errorMessage: message.errorMessage };
    }
  }
  await stream.result();

  if (accumulated.size === 0) {
    if (streamError)
      throw new ObserverStreamError(streamError.stopReason, streamError.errorMessage);
    return undefined;
  }
  return Array.from(accumulated.values());
}

/** Render observations for prompts that show the existing pool. */
export function observationsToLines(observations: readonly Observation[]): string[] {
  return observations.map(observationLine);
}
