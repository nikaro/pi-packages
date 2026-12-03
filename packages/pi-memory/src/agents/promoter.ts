import {
  agentLoop,
  type AgentContext,
  type AgentLoopConfig,
  type AgentTool,
} from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { Static } from "typebox";
import type { Reflection } from "../store.ts";
import { AGENT_LOOP_MAX_TOKENS, AGENT_LOOP_TIMEOUT_MS, boundedMaxTokens } from "../model-budget.ts";
import { joinOrEmpty, truncateRecordContent } from "../serialize.ts";
import { reflectionLine } from "../store.ts";
import {
  resolveWorkerStreamSimple,
  type StreamableModelRegistry,
  type WorkerStreamSimple,
} from "./worker-stream.ts";

const PROMOTER_SYSTEM = `You rewrite project memories into rules for AGENTS.md.

AGENTS.md is a project's instruction file: short, imperative, present-tense rules a coding assistant follows. You receive the file's current content (possibly empty — the file may not exist yet) and a list of memories distilled from past sessions of the same project. For each memory, decide how it becomes part of that file.

Call the commit_rules tool exactly once, with one entry per memory:

- memoryId: the memory's [id], echoed exactly.
- covered: true when the file ALREADY expresses the memory's meaning. No rule is written for covered memories; set rule to an empty string.
- rule: otherwise, ONE imperative line ("Use pnpm instead of npm."). Match the file's language, capitalization, bullet style, and tone. Keep commands, paths, package names, flags, and numbers verbatim. Never explain, never justify, never add context — the rule states the practice.
- section: where the rule goes. Prefer an existing section heading that fits (echo its text without the # marks). Use a new heading only when no existing section fits, and style it like the file's own headings (short topic, e.g. "Testing"). Use null only when the file has no headings at all and its style is flat rules.

Best practices:
- Rules are grouped under short topic headings (Build, Testing, Conventions, Release, ...).
- Every rule must be actionable and specific. No placeholders, no TODOs, no wishes.
- Two memories that say the same thing become one rule: commit it for the first memory and mark the second covered.
- Do not restate or contradict rules already in the file; mark such memories covered instead.

After the tool call, reply briefly.`;

export type RuleProposal = {
  memoryId: string;
  rule: string;
  section: string | null;
  covered: boolean;
};

interface RunPromoterArgs {
  model: Model<any>;
  apiKey?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  /** Current AGENTS.md content; "" when the file does not exist. */
  agentsMd: string;
  memories: Reflection[];
  signal?: AbortSignal;
  agentLoop?: typeof agentLoop;
  maxTurns?: number;
  maxOutputTokens?: number;
  thinkingLevel?: ModelThinkingLevel;
  modelRegistry?: StreamableModelRegistry;
  streamSimple?: WorkerStreamSimple;
  /** Receives every assistant message the loop produces, for usage accounting. */
  onUsage?: (message: AssistantMessage) => void;
}

const CommitRulesSchema = Type.Object({
  rules: Type.Array(
    Type.Object({
      memoryId: Type.String({ minLength: 1, description: "The memory's [id], echoed exactly." }),
      covered: Type.Boolean({
        description: "True when the file already expresses this memory's meaning.",
      }),
      rule: Type.String({
        description: "The imperative rule line; empty string when covered.",
      }),
      section: Type.Union([Type.String(), Type.Null()], {
        description:
          "Existing section heading (without #), a new heading in the file's style, or null for flat files.",
      }),
    }),
    { minItems: 1, description: "One entry per memory." },
  ),
});

type CommitRulesArgs = Static<typeof CommitRulesSchema>;

export class PromoterStreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PromoterStreamError";
  }
}

export async function runRuleRewriter(args: RunPromoterArgs): Promise<RuleProposal[]> {
  const { model, apiKey, headers, env, agentsMd, memories, signal } = args;
  if (memories.length === 0) return [];

  const allowedMemoryIds = new Set(memories.map((memory) => memory.id));
  const proposalsByMemoryId = new Map<string, RuleProposal>();

  const commitRules: AgentTool<typeof CommitRulesSchema> = {
    name: "commit_rules",
    label: "Commit rules",
    description: "Commit the rule decision for every memory. Call exactly once.",
    parameters: CommitRulesSchema,
    execute: async (_id, params: CommitRulesArgs) => {
      let added = 0;
      let rejected = 0;
      for (const entry of params.rules) {
        const memoryId = entry.memoryId;
        if (!allowedMemoryIds.has(memoryId) || proposalsByMemoryId.has(memoryId)) {
          rejected++;
          continue;
        }
        const rule = entry.covered ? "" : truncateRecordContent(entry.rule.trim());
        if (!entry.covered && (!rule || /[\r\n]/.test(rule))) {
          rejected++;
          continue;
        }
        const section =
          entry.section === null || entry.section === undefined
            ? null
            : entry.section.trim() || null;
        proposalsByMemoryId.set(memoryId, { memoryId, rule, section, covered: entry.covered });
        added++;
      }
      return {
        content: [
          {
            type: "text",
            text: `Committed ${added} rule decision${added === 1 ? "" : "s"}${rejected > 0 ? `; ${rejected} rejected (unknown memoryId or invalid rule)` : ""}. ${proposalsByMemoryId.size}/${memories.length} memories decided.`,
          },
        ],
        details: { added, rejected, total: proposalsByMemoryId.size },
      };
    },
  };

  const userText = `CURRENT AGENTS.md:
${agentsMd.trim() === "" ? "(the file does not exist yet)" : agentsMd}

MEMORIES TO PLACE:
${joinOrEmpty(memories.map(reflectionLine))}

Decide for each memory: covered, or the rule line and its section. Call commit_rules once with all decisions.`;

  const prompts: Message[] = [
    { role: "user", content: [{ type: "text", text: userText }], timestamp: Date.now() },
  ];
  const context: AgentContext = {
    messages: [{ role: "system", content: PROMOTER_SYSTEM, timestamp: Date.now() }],
    tools: [commitRules as AgentTool<any>],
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
  let streamError: { stopReason: string; errorMessage?: string } | undefined;
  for await (const event of stream) {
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

  // An undecided memory would silently skip its tombstone, so treat an
  // incomplete pass as a failure and let the caller fall back.
  if (proposalsByMemoryId.size < memories.length) {
    if (streamError)
      throw new PromoterStreamError(
        `promoter stream ended with stopReason "${streamError.stopReason}"${streamError.errorMessage ? `: ${streamError.errorMessage}` : ""}`,
      );
    throw new PromoterStreamError(
      `promoter decided on ${proposalsByMemoryId.size} of ${memories.length} memories`,
    );
  }
  // Preserve the input memory order for a stable preview.
  return memories.map((memory) => proposalsByMemoryId.get(memory.id)!);
}
