import type { Model } from "@earendil-works/pi-ai";

export const AGENT_LOOP_MAX_TOKENS = 32_000;

/**
 * Request timeout for the background memory-agent loops.
 *
 * The main session sends every provider request with a generous idle-based
 * timeout, but an extension-spawned loop gets no `timeoutMs` unless it sets
 * one, and some pi-ai providers then cap the whole streamed response at a
 * small default (60s). A long observer run on a slow provider then aborts
 * with "The operation was aborted due to timeout". Ten minutes matches the
 * OpenAI/Anthropic SDK defaults and stays finite so a hung request cannot
 * hold the consolidation lock forever.
 */
export const AGENT_LOOP_TIMEOUT_MS = 600_000;

export function boundedMaxTokens(
  model: Model<any>,
  requested: number = AGENT_LOOP_MAX_TOKENS,
): number {
  return typeof model.maxTokens === "number" && model.maxTokens > 0
    ? Math.min(model.maxTokens, requested)
    : requested;
}
