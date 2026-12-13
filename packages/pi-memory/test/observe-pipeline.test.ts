import { mkdtempSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-memory-agent-"));
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockAgents = vi.hoisted(() => ({
  runObserver: vi.fn(),
  runReflector: vi.fn(),
}));

vi.mock("../src/agents/observer.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/agents/observer.ts")>()),
  runObserver: mockAgents.runObserver,
}));
vi.mock("../src/agents/reflector.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/agents/reflector.ts")>()),
  runReflector: mockAgents.runReflector,
}));

import { ObserverStreamError } from "../src/agents/observer.ts";
import { maybeLaunchPipeline, registerObservePipeline } from "../src/hooks/observe.ts";
import { PipelineState } from "../src/runtime.ts";
import { MemoryStore, makeObservation, makeReflection, storePathFor } from "../src/store.ts";

function customMessage(id: string, content: string) {
  return { type: "custom_message", id, timestamp: "2026-11-17T10:00:00.000Z", content };
}

function setup(args: {
  entries?: unknown[];
  observeAfterTokens?: number;
  reflectAfterTokens?: number;
  sessionId?: string;
  storeEntries?: string;
  appendUsage?: (record: unknown) => void;
}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-memory-pipeline-"));
  const handlers: Record<string, (event: unknown, ctx: any) => void> = {};
  const pi = {
    on: vi.fn((eventName: string, cb: (event: unknown, ctx: any) => void) => {
      handlers[eventName] = cb;
    }),
  };
  const runtime = new PipelineState(args.appendUsage);
  runtime.config = {
    ...runtime.config,
    observeAfterTokens: args.observeAfterTokens ?? 1,
    reflectAfterTokens: args.reflectAfterTokens ?? 1,
  };
  if (args.storeEntries) {
    const path = storePathFor(dir);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, args.storeEntries, "utf8");
  }
  registerObservePipeline(pi as any, runtime);
  const modelRegistry = {
    getApiKeyAndHeaders: vi.fn(
      async (): Promise<{
        apiKey?: string;
        headers?: Record<string, string>;
      }> => ({ apiKey: "key", headers: { h: "v" } }),
    ),
  };
  const ctx = {
    hasUI: true,
    ui: { notify: vi.fn() },
    model: { provider: "session", contextWindow: 200_000 },
    modelRegistry,
    cwd: dir,
    isProjectTrusted: () => true,
    sessionManager: {
      getBranch: () => args.entries ?? [],
      getSessionId: () => args.sessionId ?? "session-1",
      getSessionFile: () => undefined,
    },
  };
  return {
    runtime,
    ctx,
    fire: (event = "turn_end") => handlers[event]!(undefined, ctx),
    launch: () => maybeLaunchPipeline(runtime, ctx as any),
    storePath: storePathFor(dir),
    loadStore: () => MemoryStore.load(storePathFor(dir)),
  };
}

beforeEach(() => {
  mockAgents.runObserver.mockReset();
  mockAgents.runReflector.mockReset();
  mockAgents.runObserver.mockResolvedValue(undefined);
  mockAgents.runReflector.mockResolvedValue({ reflections: [], droppedObservationIds: [] });
});

describe("registerObservePipeline", () => {
  it("registers agent_start and turn_end entrypoints", () => {
    const pi = { on: vi.fn() };
    registerObservePipeline(pi as any, new PipelineState());
    expect(pi.on).toHaveBeenCalledWith("agent_start", expect.any(Function));
    expect(pi.on).toHaveBeenCalledWith("turn_end", expect.any(Function));
  });
});

describe("worker usage reporting", () => {
  it("reports each stage's usage to the session with the stage as note", async () => {
    const records: any[] = [];
    const obs = makeObservation({
      content: "User prefers pnpm over npm",
      timestamp: "2026-11-17 10:00",
      relevance: "high",
      sourceEntryIds: ["raw-1"],
    });
    mockAgents.runObserver.mockImplementationOnce(async (args: any) => {
      args.onUsage({ role: "assistant", provider: "p", model: "m", usage: { totalTokens: 7 } });
      return [obs];
    });
    mockAgents.runReflector.mockImplementationOnce(async (args: any) => {
      args.onUsage({ role: "assistant", provider: "p", model: "m", usage: { totalTokens: 3 } });
      return { reflections: [], droppedObservationIds: [] };
    });
    const h = setup({
      entries: [customMessage("raw-1", "x".repeat(40))],
      appendUsage: (record) => records.push(record),
    });

    await h.launch();

    expect(records).toEqual([
      { kind: "memory", provider: "p", model: "m", usage: { totalTokens: 7 }, note: "observer" },
      { kind: "memory", provider: "p", model: "m", usage: { totalTokens: 3 }, note: "reflector" },
    ]);
  });
});

describe("pipeline triggers", () => {
  it("does not launch for untrusted projects", async () => {
    const h = setup({ entries: [customMessage("raw-1", "xxxxxxxxxxxxxxxx")] });
    h.ctx.isProjectTrusted = () => false;
    await h.launch();
    expect(mockAgents.runObserver).not.toHaveBeenCalled();
    expect(existsSync(h.storePath)).toBe(false);
  });

  it("does not launch when no session identity is available", async () => {
    const h = setup({ sessionId: undefined as unknown as string });
    h.fire();
    expect(mockAgents.runObserver).not.toHaveBeenCalled();
  });

  it("does not launch below all thresholds", async () => {
    const h = setup({
      entries: [customMessage("raw-1", "x")],
      observeAfterTokens: 10_000,
      reflectAfterTokens: 10_000,
    });
    await h.launch();
    expect(mockAgents.runObserver).not.toHaveBeenCalled();
    expect(mockAgents.runReflector).not.toHaveBeenCalled();
  });

  it("does not launch while a run is already in flight", async () => {
    const h = setup({ entries: [customMessage("raw-1", "xxxxxxxxxxxxxxxx")] });
    h.runtime.inFlight = true;
    await h.launch();
    expect(mockAgents.runObserver).not.toHaveBeenCalled();
  });

  it("runs the observer when the token threshold is crossed and advances the cursor", async () => {
    const obs = makeObservation({
      content: "User prefers pnpm over npm",
      timestamp: "2026-11-17 10:00",
      relevance: "high",
      sourceEntryIds: ["raw-1"],
    });
    mockAgents.runObserver.mockResolvedValueOnce([obs]);
    const h = setup({ entries: [customMessage("raw-1", "x".repeat(40))] });

    await h.launch();

    expect(mockAgents.runObserver).toHaveBeenCalledWith(
      expect.objectContaining({
        allowedSourceEntryIds: ["raw-1"],
        apiKey: "key",
        headers: { h: "v" },
        thinkingLevel: "low",
      }),
    );
    const store = h.loadStore();
    expect(store.observations()).toHaveLength(1);
    expect(store.progressFor("session-1").observedUpToId).toBe("raw-1");
    expect(h.ctx.ui.notify).toHaveBeenCalledWith(
      expect.stringContaining("1 observation recorded"),
      "info",
    );
    expect(existsSync(h.storePath)).toBe(true);
  });

  it("notifies and holds backoff when the observer finds nothing", async () => {
    mockAgents.runObserver.mockResolvedValueOnce(undefined);
    const h = setup({ entries: [customMessage("raw-1", "x".repeat(40))] });

    await h.launch();
    expect(mockAgents.runObserver).toHaveBeenCalledTimes(1);
    expect(h.runtime.observerEmptyBackoff).toMatchObject({
      sessionIdentity: "session-1",
      coverageId: undefined,
    });
    expect(h.loadStore().progressFor("session-1").observedUpToId).toBeUndefined();

    // Same tokens and cursor: the hold prevents a second read.
    await h.launch();
    expect(mockAgents.runObserver).toHaveBeenCalledTimes(1);
  });

  it("releases the backoff once enough new tokens arrive", async () => {
    mockAgents.runObserver.mockResolvedValue(undefined);
    const h = setup({ entries: [customMessage("raw-1", "x".repeat(40))] });
    h.runtime.config.observeAfterTokens = 8;

    await h.launch();
    expect(mockAgents.runObserver).toHaveBeenCalledTimes(1);

    const entries = h.ctx.sessionManager.getBranch() as unknown[];
    entries.push(customMessage("raw-2", "y".repeat(80)));
    await h.launch();
    expect(mockAgents.runObserver).toHaveBeenCalledTimes(2);
  });

  it("reports a dead observer stream as a failure and keeps coverage", async () => {
    mockAgents.runObserver.mockRejectedValueOnce(new ObserverStreamError("error", "gateway down"));
    const h = setup({ entries: [customMessage("raw-1", "x".repeat(40))] });

    await h.launch();

    expect(h.ctx.ui.notify).toHaveBeenCalledWith(
      expect.stringContaining("observer failed"),
      "warning",
    );
    expect(h.loadStore().observations()).toHaveLength(0);
  });

  it("forwards header-only auth (no apiKey) from the session model", async () => {
    mockAgents.runObserver.mockResolvedValueOnce(undefined);
    const h = setup({ entries: [customMessage("raw-1", "x".repeat(40))] });
    h.ctx.modelRegistry.getApiKeyAndHeaders.mockResolvedValueOnce({
      apiKey: undefined,
      headers: { Authorization: "Bearer oauth" },
    });

    await h.launch();

    expect(mockAgents.runObserver).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: undefined, headers: { Authorization: "Bearer oauth" } }),
    );
  });
});

describe("reflector stage", () => {
  it("chains after the observer, records reflections and drops, advances the cursor", async () => {
    const reflection = makeReflection({
      content: "The project uses pnpm for all package management",
      supportingObservationIds: ["aaaaaaaaaaaa"],
    });
    mockAgents.runObserver.mockResolvedValueOnce([
      makeObservation({
        content: "User prefers pnpm over npm",
        timestamp: "2026-11-17 10:00",
        relevance: "high",
        sourceEntryIds: ["raw-1"],
      }),
    ]);
    mockAgents.runReflector.mockResolvedValueOnce({
      reflections: [reflection],
      droppedObservationIds: ["bbbbbbbbbbbb"],
    });
    const h = setup({ entries: [customMessage("raw-1", "x".repeat(80))] });

    await h.launch();

    expect(mockAgents.runReflector).toHaveBeenCalledTimes(1);
    const store = h.loadStore();
    expect(store.reflections()).toHaveLength(1);
    expect(store.progressFor("session-1").reflectedUpToId).toBe("raw-1");
    // The drop tombstone is written even for ids absent from the pool.
    expect(store.entries.some((entry) => entry.kind === "observationsDropped")).toBe(true);
    expect(h.ctx.ui.notify).toHaveBeenCalledWith(
      expect.stringContaining("1 reflection recorded"),
      "info",
    );
  });

  it("skips the reflector when nothing has been observed yet", async () => {
    mockAgents.runReflector.mockResolvedValueOnce({ reflections: [], droppedObservationIds: [] });
    const h = setup({ entries: [customMessage("raw-1", "x".repeat(80))] });

    await h.launch();

    expect(mockAgents.runReflector).not.toHaveBeenCalled();
  });

  it("skips the reflector when its threshold is not reached", async () => {
    const prior = makeObservation({
      content: "Old observation",
      timestamp: "2026-11-17 09:00",
      relevance: "low",
      sourceEntryIds: ["raw-0"],
    });
    mockAgents.runReflector.mockReset();
    mockAgents.runReflector.mockResolvedValue({ reflections: [], droppedObservationIds: [] });
    const h = setup({
      entries: [customMessage("raw-1", "x".repeat(40))],
      storeEntries: `${JSON.stringify({
        at: "2026-11-17T09:00:00.000Z",
        kind: "observation",
        sessionId: "session-1",
        observation: prior,
      })}\n${JSON.stringify({
        at: "2026-11-17T09:00:00.000Z",
        kind: "progress",
        sessionId: "session-1",
        observedUpToId: "raw-0",
      })}\n`,
      reflectAfterTokens: 10_000,
    });

    await h.launch();

    expect(mockAgents.runReflector).not.toHaveBeenCalled();
  });
});
