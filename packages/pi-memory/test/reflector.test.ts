import { describe, expect, it } from "vitest";

import {
  makeObservation,
  makeReflection,
  type Observation,
  type Reflection,
} from "../src/store.ts";
import {
  normalizeSupportingObservationIds,
  observationPoolMetrics,
  runReflector,
} from "../src/agents/reflector.ts";

function fakeAgentLoop(
  handler: (prompts: any[], context: any, config: any) => Promise<void> | void,
  events: any[] = [],
): any {
  return ((prompts: any[], context: any, config: any) => ({
    async *[Symbol.asyncIterator]() {
      for (const event of events) yield event;
    },
    result: async () => {
      await handler(prompts, context, config);
      return {};
    },
  })) as any;
}

function observation(content: string, relevance: Observation["relevance"] = "medium"): Observation {
  return makeObservation({
    content,
    timestamp: "2026-11-17 10:00",
    relevance,
    sourceEntryIds: ["entry-a"],
  });
}

function reflection(content: string, supporting: string[]): Reflection {
  return makeReflection({ content, supportingObservationIds: supporting });
}

const baseArgs = () => ({
  model: {} as any,
  apiKey: "test",
  reflections: [] as Reflection[],
  observations: [observation("User prefers pnpm over npm", "high")],
  maxDropsAllowed: 0,
});

describe("runReflector", () => {
  it("returns empty results without observations", async () => {
    const result = await runReflector({ ...baseArgs(), observations: [] });
    expect(result).toEqual({ reflections: [], droppedObservationIds: [] });
  });

  it("records reflections with normalized supporting ids and computed tokenCount", async () => {
    const pool = observation("User prefers pnpm over npm");
    const loop = fakeAgentLoop(async (_prompts, context) => {
      await context.tools[0].execute("tool-1", {
        reflections: [
          {
            content: "The project uses pnpm for all package management",
            supportingObservationIds: [pool.id],
          },
        ],
      });
    });

    const result = await runReflector({
      ...baseArgs(),
      observations: [pool],
      agentLoop: loop,
    });

    expect(result.reflections).toHaveLength(1);
    expect(result.reflections[0].content).toBe("The project uses pnpm for all package management");
    expect(result.reflections[0].supportingObservationIds).toEqual([pool.id]);
    expect(result.reflections[0].tokenCount).toBeGreaterThan(0);
    expect(result.reflections[0].id).toMatch(/^[a-f0-9]{12}$/);
  });

  it("rejects invalid tool output: multiline content, unknown support ids, empty batches", async () => {
    const loop = fakeAgentLoop(async (_prompts, context) => {
      await context.tools[0].execute("tool-1", {
        reflections: [
          { content: "two\nlines", supportingObservationIds: ["obs-1"] },
          { content: "unknown support", supportingObservationIds: ["missing"] },
          { content: "no support ids", supportingObservationIds: [] },
        ],
      });
    });

    const result = await runReflector({ ...baseArgs(), agentLoop: loop });
    expect(result.reflections).toHaveLength(0);
  });

  it("dedupes reflections against existing ones and within the run", async () => {
    const existing = reflection("User prefers pnpm over npm", ["obs-1"]);
    const loop = fakeAgentLoop(async (_prompts, context) => {
      await context.tools[0].execute("tool-1", {
        reflections: [
          { content: "User prefers pnpm over npm", supportingObservationIds: ["obs-1"] },
          { content: "User prefers pnpm over npm", supportingObservationIds: ["obs-1"] },
        ],
      });
    });

    const result = await runReflector({
      ...baseArgs(),
      reflections: [existing],
      agentLoop: loop,
    });
    expect(result.reflections).toHaveLength(0);
  });

  it("drops only allowed observation ids and caps at maxDropsAllowed", async () => {
    const a = observation("Stale build note");
    const b = observation("Another stale note");
    const loop = fakeAgentLoop(async (_prompts, context) => {
      await context.tools[0].execute("tool-1", {
        dropObservationIds: [a.id, b.id, "invented-id"],
      });
    });

    const result = await runReflector({
      ...baseArgs(),
      observations: [a, b],
      maxDropsAllowed: 1,
      agentLoop: loop,
    });

    expect(result.droppedObservationIds).toEqual([a.id]);
  });

  it("ignores drops entirely when pruning is disabled", async () => {
    const a = observation("Stale build note");
    const loop = fakeAgentLoop(async (_prompts, context) => {
      await context.tools[0].execute("tool-1", { dropObservationIds: [a.id] });
    });

    const result = await runReflector({
      ...baseArgs(),
      observations: [a],
      maxDropsAllowed: 0,
      agentLoop: loop,
    });

    expect(result.droppedObservationIds).toHaveLength(0);
  });

  it("tells the model when the pool is within target and pruning is off", async () => {
    let userText = "";
    const loop = fakeAgentLoop(async (prompts) => {
      userText = prompts[0].content[0].text;
    });

    await runReflector({ ...baseArgs(), agentLoop: loop });

    expect(userText).toContain("within its target");
    expect(userText).toContain("do not drop");
  });

  it("advertises the drop cap when the pool is over target", async () => {
    let userText = "";
    const loop = fakeAgentLoop(async (prompts) => {
      userText = prompts[0].content[0].text;
    });

    await runReflector({
      ...baseArgs(),
      observations: Array.from({ length: 8 }, (_, i) => observation(`Note number ${i}`)),
      maxDropsAllowed: 3,
      agentLoop: loop,
    });

    expect(userText).toContain("Maximum drops allowed this run: 3");
  });
});

describe("observationPoolMetrics", () => {
  it("computes the drop cap from pool size over target", () => {
    const observations = Array.from({ length: 4 }, (_, i) => observation(`Note ${i}`));
    const withinTarget = observationPoolMetrics(observations, 100_000);
    expect(withinTarget.overTarget).toBe(false);
    expect(withinTarget.maxDropsAllowed).toBe(0);

    const overTarget = observationPoolMetrics(observations, 1);
    expect(overTarget.overTarget).toBe(true);
    expect(overTarget.maxDropsAllowed).toBe(4);
    expect(overTarget.maxDropsAllowed).toBeLessThanOrEqual(observations.length);
  });
});

describe("normalizeSupportingObservationIds", () => {
  it("keeps only allowed ids in pool order and rejects unknown ones", () => {
    expect(normalizeSupportingObservationIds(["b", "a"], ["a", "b"])).toEqual(["a", "b"]);
    expect(normalizeSupportingObservationIds(["missing"], ["a"])).toBeUndefined();
    expect(normalizeSupportingObservationIds([], ["a"])).toBeUndefined();
  });
});

describe("runReflector usage reporting", () => {
  it("forwards every assistant message the loop produces", async () => {
    const message = {
      role: "assistant",
      stopReason: "stop",
      provider: "test",
      model: "test-model",
      usage: { input: 1, output: 2, totalTokens: 3 },
    };
    const loop = fakeAgentLoop(() => {}, [{ type: "message_end", message }]);
    const reported: unknown[] = [];

    await runReflector({ ...baseArgs(), agentLoop: loop, onUsage: (m) => reported.push(m) });

    expect(reported).toEqual([message]);
  });
});
