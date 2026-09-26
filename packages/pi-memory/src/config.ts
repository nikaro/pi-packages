/**
 * Tuning values for background memory work.
 *
 * There are no user settings: the extension runs on these defaults. They are
 * collected in one object so tests can vary them per scenario.
 */
export interface Config {
  /** Source tokens that must arrive since the last observation run before the observer fires again. */
  observeAfterTokens: number;
  /** Source tokens that must arrive since the last reflection run before the reflector fires again. */
  reflectAfterTokens: number;
  /** Source tokens counted after the last compaction before proactive compaction triggers. */
  compactAfterTokens: number;
  /** Token budget for the observation pool when compaction folds the full ledger. */
  observationsPoolMaxTokens: number;
  /** Active-observation pool size the dropper prunes toward after each reflection. */
  observationsPoolTargetTokens: number;
  /** Shared turn cap for the observer, reflector, and dropper agent loops. */
  agentMaxTurns: number;
  /** Maximum output tokens requested for memory-agent loops. */
  agentMaxTokens: number;
}

export const DEFAULTS: Config = {
  observeAfterTokens: 10_000,
  reflectAfterTokens: 20_000,
  compactAfterTokens: 81_000,
  observationsPoolMaxTokens: 20_000,
  observationsPoolTargetTokens: 10_000,
  agentMaxTurns: 16,
  agentMaxTokens: 32_000,
};

/** Observer chunk cap used when the model's context window is unknown. */
export const OBSERVER_CHUNK_FALLBACK_MAX_TOKENS = 60_000;

/** Smallest useful observer chunk: enough for labels, omission markers, and source context. */
export const OBSERVER_CHUNK_MIN_TOKENS = 256;

/**
 * Fraction of the model's context window used for the derived observer chunk
 * cap. Chunk sizes are estimated at ~4 chars/token, which can undercount real
 * tokens by up to ~4x on non-ASCII content, so 0.2 keeps even the worst case
 * at ~80% of the window with room left for the system prompt, prior memory,
 * and the response.
 */
export const OBSERVER_CHUNK_CONTEXT_RATIO = 0.2;

/**
 * Resolve the maximum estimated tokens the observer serializes into one
 * chunk, derived from the session model's context window.
 *
 * Without a cap, a backlog that outgrows the model's context window (e.g.
 * after repeated observer failures, or when the extension is enabled mid-way
 * into a long session) makes every observer call fail, so coverage never
 * advances and the session can never recover. With the cap, oversized
 * backlogs are drained oldest-first across successive runs.
 */
export function resolveObserverChunkMaxTokens(contextWindow: number | undefined): number {
  if (typeof contextWindow === "number" && Number.isFinite(contextWindow) && contextWindow > 0) {
    return Math.max(
      OBSERVER_CHUNK_MIN_TOKENS,
      Math.floor(contextWindow * OBSERVER_CHUNK_CONTEXT_RATIO),
    );
  }
  return OBSERVER_CHUNK_FALLBACK_MAX_TOKENS;
}
