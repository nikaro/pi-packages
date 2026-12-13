import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-memory-agent-"));
import { describe, expect, it, vi } from "vitest";
import { runRuleRewriter } from "../src/agents/promoter.ts";
import { applyPromotions, registerPromoteCommand } from "../src/commands/promote.ts";
import { MemoryStore, makeReflection, storePathFor } from "../src/store.ts";

function fakeAgentLoop(
  handler: (prompts: any[], context: any, config: any) => Promise<void>,
  events: any[] = [],
) {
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

function reflection(content: string) {
  return makeReflection({ content, supportingObservationIds: ["aaaaaaaaaaaa"] });
}

describe("runRuleRewriter", () => {
  const memories = [reflection("The project uses pnpm"), reflection("Tests run via vitest")];
  const baseArgs = () => ({
    model: {} as any,
    apiKey: "key",
    agentsMd: "",
    memories,
  });

  it("forwards every assistant message the loop produces for usage accounting", async () => {
    const message = {
      role: "assistant",
      stopReason: "stop",
      provider: "test",
      model: "test-model",
      usage: { input: 1, output: 2, totalTokens: 3 },
    };
    const loop = fakeAgentLoop(
      async (_prompts, context) => {
        await context.tools[0].execute("tool-1", {
          rules: memories.map((memory) => ({
            memoryId: memory.id,
            covered: true,
            rule: "",
            section: null,
          })),
        });
      },
      [{ type: "message_end", message }],
    );
    const reported: unknown[] = [];

    await runRuleRewriter({ ...baseArgs(), agentLoop: loop, onUsage: (m) => reported.push(m) });

    expect(reported).toEqual([message]);
  });

  it("maps decisions onto memories in input order", async () => {
    const loop = fakeAgentLoop(async (_prompts, context) => {
      await context.tools[0].execute("tool-1", {
        rules: [
          {
            memoryId: memories[1].id,
            covered: false,
            rule: "Run tests with vitest.",
            section: "Testing",
          },
          {
            memoryId: memories[0].id,
            covered: false,
            rule: "Use pnpm, never npm.",
            section: "Build",
          },
        ],
      });
    });

    const proposals = await runRuleRewriter({ ...baseArgs(), agentLoop: loop });

    expect(proposals.map((p) => p.memoryId)).toEqual([memories[0].id, memories[1].id]);
    expect(proposals[1]).toEqual({
      memoryId: memories[1].id,
      rule: "Run tests with vitest.",
      section: "Testing",
      covered: false,
    });
  });

  it("accepts covered memories with empty rules", async () => {
    const loop = fakeAgentLoop(async (_prompts, context) => {
      await context.tools[0].execute("tool-1", {
        rules: [
          { memoryId: memories[0].id, covered: true, rule: "", section: null },
          { memoryId: memories[1].id, covered: false, rule: "Use vitest.", section: null },
        ],
      });
    });

    const proposals = await runRuleRewriter({ ...baseArgs(), agentLoop: loop });
    expect(proposals[0].covered).toBe(true);
    expect(proposals[0].rule).toBe("");
  });

  it("counts rejected entries as undecided and fails the pass", async () => {
    const loop = fakeAgentLoop(async (_prompts, context) => {
      await context.tools[0].execute("tool-1", {
        rules: [
          { memoryId: "unknown000000", covered: false, rule: "x", section: null },
          { memoryId: memories[0].id, covered: false, rule: "two\nlines", section: null },
          { memoryId: memories[1].id, covered: false, rule: "ok", section: null },
        ],
      });
    });

    // One memory decided (memories[1]); the other was rejected, so the
    // incomplete pass fails instead of silently skipping its tombstone.
    await expect(runRuleRewriter({ ...baseArgs(), agentLoop: loop })).rejects.toThrow(
      /decided on 1 of 2/,
    );
  });

  it("throws when the pass is incomplete", async () => {
    const loop = fakeAgentLoop(async (_prompts, context) => {
      await context.tools[0].execute("tool-1", {
        rules: [{ memoryId: memories[0].id, covered: true, rule: "", section: null }],
      });
    });

    await expect(runRuleRewriter({ ...baseArgs(), agentLoop: loop })).rejects.toThrow(
      /decided on 1 of 2/,
    );
  });

  it("shows the current AGENTS.md and memory ids to the model", async () => {
    let userText = "";
    const loop = fakeAgentLoop(async (prompts, context) => {
      userText = prompts[0].content[0].text;
      await context.tools[0].execute("tool-1", {
        rules: memories.map((memory) => ({
          memoryId: memory.id,
          covered: true,
          rule: "",
          section: null,
        })),
      });
    });

    await runRuleRewriter({
      ...baseArgs(),
      agentsMd: "## Build\n\nUse pnpm.\n",
      agentLoop: loop,
    });

    expect(userText).toContain("## Build");
    expect(userText).toContain(`[${memories[0].id}]`);
  });
});

describe("applyPromotions", () => {
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), "pi-memory-promote-"));
    const agentsMdPath = join(dir, "AGENTS.md");
    const store = new MemoryStore(storePathFor(dir));
    return { dir, agentsMdPath, store };
  }

  it("groups rules per section, creates the file, and tombstones every processed id", () => {
    const { agentsMdPath, store } = setup();
    const m1 = reflection("The project uses pnpm");
    const m2 = reflection("Tests run via vitest");
    const m3 = reflection("Already covered practice");

    const result = applyPromotions({
      agentsMdPath,
      proposals: [
        { memoryId: m1.id, rule: "Use pnpm, never npm.", section: "Build", covered: false },
        { memoryId: m2.id, rule: "Run tests with vitest.", section: "Build", covered: false },
        { memoryId: m3.id, rule: "", section: null, covered: true },
      ],
      store,
      sessionId: "session-1",
    });

    expect(result).toEqual({ written: 2, covered: 1 });
    expect(readFileSync(agentsMdPath, "utf8")).toBe(
      "## Build\nUse pnpm, never npm.\nRun tests with vitest.\n",
    );
    const promoted = store.entries.find((entry) => entry.kind === "reflectionPromoted");
    expect(promoted && promoted.kind === "reflectionPromoted" && promoted.reflectionIds).toEqual([
      m1.id,
      m2.id,
      m3.id,
    ]);
    expect(store.activeReflections().map((r) => r.id)).not.toContain(m1.id);
  });

  it("appends to an existing AGENTS.md in the right sections", () => {
    const { agentsMdPath, store } = setup();
    writeFileSync(agentsMdPath, "## Build\n\nUse pnpm.\n\n## Testing\n\nRun vitest.\n", "utf8");
    const m = reflection("Never commit to main");

    applyPromotions({
      agentsMdPath,
      proposals: [
        {
          memoryId: m.id,
          rule: "Never commit directly to main.",
          section: "Testing",
          covered: false,
        },
      ],
      store,
      sessionId: "s1",
    });

    expect(readFileSync(agentsMdPath, "utf8")).toBe(
      "## Build\n\nUse pnpm.\n\n## Testing\n\nRun vitest.\nNever commit directly to main.\n",
    );
  });
});

describe("/memory:promote command", () => {
  type SelectResponse =
    | string
    | ((reflections: ReturnType<MemoryStore["activeReflections"]>) => string);
  function harness(args: {
    reflections: number;
    selectResponses: (SelectResponse | undefined)[];
    confirmResponse?: boolean;
    model?: unknown;
  }) {
    const dir = mkdtempSync(join(tmpdir(), "pi-memory-promote-cmd-"));
    const store = new MemoryStore(storePathFor(dir));
    for (let i = 0; i < args.reflections; i++) {
      store.append({
        kind: "reflection",
        sessionId: "s1",
        reflection: reflection(`Memory number ${i}`),
      });
    }
    const registered: Record<
      string,
      { description: string; handler: (args: string, ctx: any) => Promise<void> }
    > = {};
    const pi = {
      registerCommand: (name: string, def: any) => {
        registered[name] = def;
      },
    };
    registerPromoteCommand(pi as any);
    let selectCall = 0;
    const ctx = {
      hasUI: true,
      cwd: dir,
      model: "model" in args ? args.model : undefined,
      modelRegistry: { getApiKeyAndHeaders: vi.fn() },
      sessionManager: { getSessionId: () => "session-1" },
      isProjectTrusted: () => true,
      ui: {
        notify: vi.fn(),
        select: vi.fn(async () => {
          const response = args.selectResponses[selectCall++];
          if (typeof response === "function") return response(store.activeReflections());
          return response;
        }),
        confirm: vi.fn(async () => args.confirmResponse ?? true),
        input: vi.fn(
          async (_title?: string, _placeholder?: string): Promise<string | undefined> => undefined,
        ),
      },
    };
    const reflections = store.activeReflections();
    return { ctx, handler: registered["memory:promote"].handler, store, dir, reflections };
  }

  it("exits early when the store has no active reflections", async () => {
    const h = harness({ reflections: 0, selectResponses: [] });
    await h.handler("", h.ctx);
    expect(h.ctx.ui.notify).toHaveBeenCalledWith("Nothing in memory to promote yet.", "info");
    expect(h.ctx.ui.select).not.toHaveBeenCalled();
  });

  it("does nothing when the user cancels selection", async () => {
    const h = harness({ reflections: 2, selectResponses: [undefined] });
    await h.handler("", h.ctx);
    expect(h.ctx.ui.confirm).not.toHaveBeenCalled();
    expect(existsSync(join(h.dir, "AGENTS.md"))).toBe(false);
  });

  it("falls back to manual placement when no model is available and writes on confirm", async () => {
    // Calls in order: pick the memory, finish selection, then choose the
    // placement and the new heading in the fallback flow.
    const h = harness({
      reflections: 1,
      selectResponses: [
        (all) => `[${all[0].id}] Memory number 0`,
        "Finish selection",
        "+ New section…",
      ],
      confirmResponse: true,
    });
    h.ctx.ui.input.mockResolvedValueOnce("Practices");

    await h.handler("", h.ctx);

    expect(readFileSync(join(h.dir, "AGENTS.md"), "utf8")).toContain("Memory number 0");
    expect(readFileSync(join(h.dir, "AGENTS.md"), "utf8")).toContain("## Practices");
    expect(h.ctx.ui.notify).toHaveBeenCalledWith(
      expect.stringContaining("1 rule added to AGENTS.md"),
      "info",
    );
  });

  it("writes nothing when the user rejects the confirm dialog", async () => {
    const h = harness({
      reflections: 1,
      selectResponses: ["[aaaaaaaaaaaa] Memory number 0", "Finish selection"],
      confirmResponse: false,
    });
    h.ctx.ui.select
      .mockImplementationOnce(async () => "[aaaaaaaaaaaa] Memory number 0")
      .mockImplementationOnce(async () => "End of file (no section)");

    await h.handler("", h.ctx);

    expect(existsSync(join(h.dir, "AGENTS.md"))).toBe(false);
  });

  it("refuses to run for untrusted projects", async () => {
    const h = harness({ reflections: 1, selectResponses: [] });
    h.ctx.isProjectTrusted = () => false;
    await h.handler("", h.ctx);
    expect(h.ctx.ui.notify).toHaveBeenCalledWith(
      "Project is not trusted; memory promotion is unavailable",
      "warning",
    );
  });
});
