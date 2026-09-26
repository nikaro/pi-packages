import { describe, expect, it } from "vitest";

import {
  OBSERVER_CHUNK_CONTEXT_RATIO,
  OBSERVER_CHUNK_FALLBACK_MAX_TOKENS,
  OBSERVER_CHUNK_MIN_TOKENS,
  resolveObserverChunkMaxTokens,
} from "../src/config.ts";

describe("resolveObserverChunkMaxTokens", () => {
  it("derives the cap from the model context window", () => {
    expect(resolveObserverChunkMaxTokens(1_000_000)).toBe(
      Math.floor(1_000_000 * OBSERVER_CHUNK_CONTEXT_RATIO),
    );
    expect(resolveObserverChunkMaxTokens(200_000)).toBe(
      Math.floor(200_000 * OBSERVER_CHUNK_CONTEXT_RATIO),
    );
    expect(resolveObserverChunkMaxTokens(3)).toBe(OBSERVER_CHUNK_MIN_TOKENS);
  });

  it("falls back to the static default when the context window is unknown or invalid", () => {
    expect(resolveObserverChunkMaxTokens(undefined)).toBe(OBSERVER_CHUNK_FALLBACK_MAX_TOKENS);
    expect(resolveObserverChunkMaxTokens(0)).toBe(OBSERVER_CHUNK_FALLBACK_MAX_TOKENS);
    expect(resolveObserverChunkMaxTokens(-1)).toBe(OBSERVER_CHUNK_FALLBACK_MAX_TOKENS);
    expect(resolveObserverChunkMaxTokens(Number.NaN)).toBe(OBSERVER_CHUNK_FALLBACK_MAX_TOKENS);
    expect(resolveObserverChunkMaxTokens(Number.POSITIVE_INFINITY)).toBe(
      OBSERVER_CHUNK_FALLBACK_MAX_TOKENS,
    );
  });
});
