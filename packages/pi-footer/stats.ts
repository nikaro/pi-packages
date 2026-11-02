import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export interface TokenUsageStats {
  totalInput: number;
  totalOutput: number;
  totalCacheRead: number;
  totalCacheWrite: number;
  totalCost: number;
  /**
   * True when every contributing usage reported its billed cost
   * (Usage.cost.totalFromProvider); false when any part is a catalog
   * estimate. Vacuously true when no usage contributed.
   */
  costFromProvider: boolean;
}

// The footer re-renders on every screen update, but the entry list only
// changes when a message lands. Cache the scan for a short time, keyed on
// the entry count.
const CACHE_TTL_MS = 500;
let cache: { count: number; at: number; value: TokenUsageStats } | undefined;

/**
 * Sum the token usage and cost recorded on the session entries. This counts
 * the same things pi counts in /stats: assistant answers, tool results that
 * report usage, compaction and fork summaries, and standalone usage entries
 * (for example cache warm-up requests). Model calls that other extensions
 * make in the background are not recorded anywhere, so they are not here
 * either.
 */
export function getTokenUsageStats(ctx: ExtensionContext): TokenUsageStats {
  const entries = ctx.sessionManager.getEntries();
  if (cache && cache.count === entries.length && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.value;
  }

  const totals: TokenUsageStats = {
    totalInput: 0,
    totalOutput: 0,
    totalCacheRead: 0,
    totalCacheWrite: 0,
    totalCost: 0,
    costFromProvider: true,
  };
  for (const entry of entries) {
    let usage;
    if (entry.type === "message" && entry.message.role === "assistant") {
      usage = entry.message.usage;
    } else if (entry.type === "message" && entry.message.role === "toolResult") {
      usage = entry.message.usage;
    } else if (entry.type === "usage") {
      usage = entry.usage;
    } else if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage) {
      usage = entry.usage;
    }
    if (!usage) continue;
    totals.totalInput += usage.input;
    totals.totalOutput += usage.output;
    totals.totalCacheRead += usage.cacheRead ?? 0;
    totals.totalCacheWrite += usage.cacheWrite ?? 0;
    totals.totalCost += usage.cost.total;
    totals.costFromProvider &&= usage.cost.totalFromProvider === true;
  }

  cache = { count: entries.length, at: Date.now(), value: totals };
  return totals;
}

export interface ContextWindowInfo {
  percent: string;
  percentValue: number;
  windowSize: number;
}

/**
 * How full the context window is. The percentage comes from pi itself; when
 * pi cannot measure it yet (for example right after a compaction), fall back
 * to a rough estimate from the ledger and display "?".
 */
export function getContextWindowInfo(ctx: ExtensionContext): ContextWindowInfo {
  const contextUsage = ctx.getContextUsage();
  const windowSize = contextUsage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
  const stats = getTokenUsageStats(ctx);
  const percentValue =
    contextUsage?.percent ??
    (windowSize > 0 ? ((stats.totalInput + stats.totalOutput) / windowSize) * 100 : 0);
  return {
    percent: contextUsage?.percent != null ? percentValue.toFixed(1) : "?",
    percentValue,
    windowSize,
  };
}
