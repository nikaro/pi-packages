import type { AgentLoopConfig } from "@earendil-works/pi-agent-core";
import type {
  AssistantMessageEventStream,
  Context,
  Message,
  Model,
  ModelThinkingLevel,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { streamSimple as compatStreamSimple } from "@earendil-works/pi-ai/compat";
import { AGENT_LOOP_MAX_TOKENS, AGENT_LOOP_TIMEOUT_MS, boundedMaxTokens } from "../model-budget.ts";

/** Worker settings shared by every background agent loop. */
interface WorkerLoopSettings {
  thinkingLevel?: ModelThinkingLevel;
  maxTurns?: number;
  maxOutputTokens?: number;
}

/**
 * Build the AgentLoopConfig shared by the background agents: budgeted token
 * cap, sequential tool execution, and an optional turn cap whose counter
 * ignores turns that end in an error or an abort.
 */
export function buildWorkerLoopConfig(
  model: Model<any>,
  apiKey: string | undefined,
  headers: Record<string, string> | undefined,
  env: Record<string, string> | undefined,
  settings: WorkerLoopSettings,
): AgentLoopConfig {
  const reasoning = (model as { reasoning?: unknown }).reasoning;
  const thinkingLevel = settings.thinkingLevel ?? "low";
  const maxTurns = settings.maxTurns && settings.maxTurns > 0 ? settings.maxTurns : undefined;
  let turnCount = 0;
  return {
    model,
    apiKey,
    headers,
    env,
    maxTokens: boundedMaxTokens(model, settings.maxOutputTokens ?? AGENT_LOOP_MAX_TOKENS),
    timeoutMs: AGENT_LOOP_TIMEOUT_MS,
    convertToLlm: (msgs) => msgs as Message[],
    toolExecution: "sequential",
    ...(reasoning && thinkingLevel !== "off" ? { reasoning: thinkingLevel } : {}),
    ...(maxTurns !== undefined
      ? {
          finishTurn: (turn) => {
            if (turn.message.stopReason === "error" || turn.message.stopReason === "aborted")
              return;
            return ++turnCount >= maxTurns ? { action: "end" } : undefined;
          },
        }
      : {}),
  };
}

export type WorkerStreamSimple = (
  model: Model<any>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream;

/**
 * The parts of Pi's model registry that background workers need. Pi does not
 * put a typed `streamSimple` on the extension-facing object, so we take it as
 * an optional field and fall back to the other ways to reach a stream
 * function when it is missing.
 */
export type StreamableModelRegistry = {
  streamSimple?: WorkerStreamSimple;
  getRegisteredProviderConfig?: (providerId: string) =>
    | {
        api?: string;
        streamSimple?: WorkerStreamSimple;
      }
    | undefined;
};

/**
 * Pick the stream function the background worker passes to `agentLoop`.
 *
 * The fallback `streamSimple` from `@earendil-works/pi-ai/compat` only knows
 * the built-in API ids. A session can run on a custom provider registered
 * through `pi.registerProvider`, and calling compat with that model crashes
 * with "No API provider registered for api: ...". So prefer any stream
 * function the host registry offers, and only fall back to compat when none
 * is available.
 */
export function resolveWorkerStreamSimple(
  model: Model<any>,
  modelRegistry?: StreamableModelRegistry | null,
  override?: WorkerStreamSimple,
): WorkerStreamSimple {
  if (override) return override;

  const registryStream = modelRegistry?.streamSimple;
  if (typeof registryStream === "function") {
    return (nextModel, context, options) =>
      registryStream.call(modelRegistry, nextModel, context, options);
  }

  try {
    const providerConfig = modelRegistry?.getRegisteredProviderConfig?.(model.provider);
    const composed = providerConfig?.streamSimple;
    if (providerConfig?.api === model.api && typeof composed === "function") {
      return composed;
    }
  } catch {
    // A registry that does not implement this method just uses the fallback.
  }

  return compatStreamSimple;
}
