import { describe, it, expect, vi } from "vitest";

interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: { total: number; totalFromProvider?: boolean };
}

// stats.ts caches its scan in module state, so every test loads a fresh
// module.
describe("getTokenUsageStats", () => {
  let getTokenUsageStats: typeof import("../stats.ts").getTokenUsageStats;

  async function loadModule() {
    vi.resetModules();
    const mod = await import("../stats.ts");
    getTokenUsageStats = mod.getTokenUsageStats;
  }

  const usage = (u: Partial<Usage> = {}): Usage => ({
    input: 100,
    output: 50,
    cacheRead: 0,
    cacheWrite: 0,
    cost: { total: 0.01 },
    ...u,
  });

  function makeCtx(
    entries: unknown[],
    contextUsage?: { contextWindow?: number; percent?: number },
    modelContextWindow?: number,
  ): any {
    return {
      sessionManager: { getEntries: () => entries },
      getContextUsage: () => contextUsage,
      model: modelContextWindow ? { contextWindow: modelContextWindow } : undefined,
    };
  }

  const assistant = (u: Usage) => ({ type: "message", message: { role: "assistant", usage: u } });
  const user = () => ({ type: "message", message: { role: "user", content: "hello" } });
  const toolResult = (u: Usage) => ({ type: "message", message: { role: "toolResult", usage: u } });
  const usageEntry = (u: Usage) => ({ type: "usage", usage: u });
  const compaction = (u: Usage) => ({ type: "compaction", usage: u });

  it("empty entries returns zero stats", async () => {
    await loadModule();
    const result = getTokenUsageStats(makeCtx([]));
    expect(result).toEqual({
      totalInput: 0,
      totalOutput: 0,
      totalCacheRead: 0,
      totalCacheWrite: 0,
      totalCost: 0,
      costFromProvider: true,
    });
  });

  it("a single assistant message accumulates", async () => {
    await loadModule();
    const result = getTokenUsageStats(
      makeCtx([assistant(usage({ cacheRead: 200, cacheWrite: 100, cost: { total: 0.05 } }))]),
    );
    expect(result).toEqual({
      totalInput: 100,
      totalOutput: 50,
      totalCacheRead: 200,
      totalCacheWrite: 100,
      totalCost: 0.05,
      costFromProvider: false,
    });
  });

  it("multiple messages sum", async () => {
    await loadModule();
    const result = getTokenUsageStats(
      makeCtx([assistant(usage()), assistant(usage({ input: 200, output: 100 }))]),
    );
    expect(result).toEqual({
      totalInput: 300,
      totalOutput: 150,
      totalCacheRead: 0,
      totalCacheWrite: 0,
      totalCost: 0.02,
      costFromProvider: false,
    });
  });

  it("cost is provider-reported when every entry reports its billed cost", async () => {
    await loadModule();
    const result = getTokenUsageStats(
      makeCtx([
        assistant(usage({ cost: { total: 0.05, totalFromProvider: true } })),
        toolResult(usage({ cost: { total: 0.01, totalFromProvider: true } })),
      ]),
    );
    expect(result.totalCost).toBeCloseTo(0.06);
    expect(result.costFromProvider).toBe(true);
  });

  it("one estimated entry makes the combined cost estimated", async () => {
    await loadModule();
    const result = getTokenUsageStats(
      makeCtx([
        assistant(usage({ cost: { total: 0.05, totalFromProvider: true } })),
        assistant(usage({ cost: { total: 0.01 } })),
      ]),
    );
    expect(result.costFromProvider).toBe(false);
  });

  it("entries without usage are ignored", async () => {
    await loadModule();
    const result = getTokenUsageStats(makeCtx([user(), assistant(usage()), user()]));
    expect(result.totalInput).toBe(100);
    expect(result.totalOutput).toBe(50);
  });

  it("standalone usage entries count (for example cache warm-up)", async () => {
    await loadModule();
    const result = getTokenUsageStats(
      makeCtx([usageEntry(usage({ input: 5000, cost: { total: 0.02 } }))]),
    );
    expect(result.totalInput).toBe(5000);
    expect(result.totalCost).toBe(0.02);
  });

  it("tool result usage counts", async () => {
    await loadModule();
    const result = getTokenUsageStats(makeCtx([toolResult(usage({ input: 10 }))]));
    expect(result.totalInput).toBe(10);
  });

  it("compaction usage counts", async () => {
    await loadModule();
    const result = getTokenUsageStats(
      makeCtx([compaction(usage({ output: 2000, cost: { total: 0.03 } }))]),
    );
    expect(result.totalOutput).toBe(2000);
    expect(result.totalCost).toBe(0.03);
  });

  it("repeated calls within the cache TTL return the same result", async () => {
    await loadModule();
    const ctx = makeCtx([assistant(usage())]);
    const first = getTokenUsageStats(ctx);
    const second = getTokenUsageStats(ctx);
    expect(first).toBe(second);
  });
});

describe("getContextWindowInfo", () => {
  let getContextWindowInfo: typeof import("../stats.ts").getContextWindowInfo;

  async function loadModule() {
    vi.resetModules();
    const mod = await import("../stats.ts");
    getContextWindowInfo = mod.getContextWindowInfo;
  }

  function makeCtx(
    entries: unknown[],
    contextUsage?: { contextWindow?: number; percent?: number },
    modelContextWindow?: number,
  ): any {
    return {
      sessionManager: { getEntries: () => entries },
      getContextUsage: () => contextUsage,
      model: modelContextWindow ? { contextWindow: modelContextWindow } : undefined,
    };
  }

  it("uses the percentage from pi", async () => {
    await loadModule();
    const ctx = makeCtx([], { contextWindow: 10000, percent: 10 });
    const result = getContextWindowInfo(ctx);
    expect(result.percent).toBe("10.0");
    expect(result.percentValue).toBe(10);
    expect(result.windowSize).toBe(10000);
  });

  it("falls back to the model window and an estimate when pi reports no percentage", async () => {
    await loadModule();
    const entries = [
      {
        type: "message",
        message: {
          role: "assistant",
          usage: { input: 500, output: 500, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
        },
      },
    ];
    const ctx = makeCtx(entries, { contextWindow: 10000 });
    const result = getContextWindowInfo(ctx);
    expect(result.percent).toBe("?");
    expect(result.percentValue).toBe(10);
    expect(result.windowSize).toBe(10000);
  });

  it("shows ? when nothing is known", async () => {
    await loadModule();
    const result = getContextWindowInfo(makeCtx([]));
    expect(result.percent).toBe("?");
    expect(result.percentValue).toBe(0);
    expect(result.windowSize).toBe(0);
  });
});
