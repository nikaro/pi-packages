import { describe, expect, it } from "vitest";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CONTAINER_SANDBOX_EVENT } from "../../pi-container/src/runtime.ts";

describe("auto-review registration", () => {
  const events = new Map<string, Array<(data: unknown) => void>>();
  let registered: { name: string; fn: (details: unknown, log: unknown) => unknown } | undefined;

  const mockApi: ExtensionAPI = {
    on: () => {},
    appendUsage: () => {},
    events: {
      on: (channel: string, handler: (data: unknown) => void) => {
        const list = events.get(channel) ?? [];
        list.push(handler);
        events.set(channel, list);
        return () => {};
      },
      emit: () => {},
    },
  } as unknown as ExtensionAPI;

  const _mockCtx: ExtensionContext = {
    model: undefined,
    cwd: "/tmp",
    hasUI: false,
    ui: {} as ExtensionContext["ui"],
    sessionManager: {
      getSessionId: () => "test-session",
    },
    isProjectTrusted: () => true,
  } as unknown as ExtensionContext;

  it("registers an authorizer when PERMISSION_GATE_READY is emitted", async () => {
    const factory = await import("../index.ts");
    factory.default(mockApi);

    const handlers = events.get("permission-gate:ready") ?? [];
    expect(handlers).toHaveLength(1);

    handlers[0]!({
      sessionId: "test",
      registerAuthorizer: (name: string, fn: (details: unknown, log: unknown) => unknown) => {
        registered = { name, fn };
        return () => {};
      },
    });

    expect(registered?.name).toBe("auto-review");
  }, 30_000);

  it("receives 2 arguments when called by the gate (details, log)", async () => {
    expect(registered).toBeTruthy();

    const logCalls: Array<{
      event: string;
      details?: Record<string, unknown>;
    }> = [];
    const log = {
      review: (event: string, details?: Record<string, unknown>) => {
        logCalls.push({ event, details });
      },
      debug: () => {},
    };

    const result = registered!.fn({ surface: "bash", value: "echo hello" }, log);
    const verdict = await Promise.resolve(result);
    expect(verdict).toBeTruthy();
    expect(logCalls).toHaveLength(1);
    expect(logCalls[0]!.event).toBe("permission_auto_review.decision");
  });
});

describe("sandbox state across sessions", () => {
  // pi awaits session_start handlers sequentially in load order; these mocks
  // reproduce that: pi-container's handler runs to completion (and emits the
  // sandbox event) before auto-review's session_start handler is called.
  const toolHandlers = new Map<string, Array<(event: unknown, ctx: unknown) => void>>();
  const busHandlers = new Map<string, Array<(data: unknown) => void>>();
  const mockApi = {
    on: (name: string, fn: (event: unknown, ctx: unknown) => void) => {
      const list = toolHandlers.get(name) ?? [];
      list.push(fn);
      toolHandlers.set(name, list);
    },
    appendUsage: () => {},
    events: {
      on: (channel: string, fn: (data: unknown) => void) => {
        const list = busHandlers.get(channel) ?? [];
        list.push(fn);
        busHandlers.set(channel, list);
      },
      emit: (channel: string, data: unknown) => {
        for (const fn of busHandlers.get(channel) ?? []) fn(data);
      },
    },
  } as unknown as ExtensionAPI;

  const fakeModel = { provider: "test", id: "test-model" } as Model<any>;
  let capturedContent: string | undefined;
  const mockCtx = {
    model: fakeModel,
    cwd: "/Users/nicolas/project",
    hasUI: false,
    isProjectTrusted: () => true,
    modelRegistry: {
      find: () => undefined,
      getAvailable: () => [],
      complete: (_model: unknown, context: { messages: { content: string }[] }) => {
        capturedContent = context.messages[0]?.content;
        const reply = {
          content: [{ type: "text", text: '{"outcome":"allow","risk":"low","rationale":"ok"}' }],
        } as AssistantMessage;
        return Promise.resolve(reply);
      },
    },
  } as unknown as ExtensionContext;

  it("keeps container mode when the sandbox event arrives before session_start", async () => {
    const factory = await import("../index.ts");
    factory.default(mockApi);

    // pi-container's session_start completes first, announcing the boundary
    const sandboxListeners = busHandlers.get(CONTAINER_SANDBOX_EVENT) ?? [];
    expect(sandboxListeners).toHaveLength(1);
    sandboxListeners[0]!({
      active: true,
      runtime: "container",
      guestWorkspace: "/Users/nicolas/project",
      mounts: [],
    });

    // then auto-review's session_start handler runs
    for (const fn of toolHandlers.get("session_start") ?? []) fn({}, mockCtx);

    // the gate registers the authorizer and a bash ask runs the review
    const gateListeners = busHandlers.get("permission-gate:ready") ?? [];
    expect(gateListeners).toHaveLength(1);
    let review: Promise<unknown> | undefined;
    gateListeners[0]!({
      sessionId: "test",
      registerAuthorizer: (
        _name: string,
        fn: (details: { surface: string; value: string }, log: unknown) => Promise<unknown>,
      ) => {
        review = fn({ surface: "bash", value: "ls -la" }, { review: () => {}, debug: () => {} });
        return () => {};
      },
    });
    await review;

    expect(capturedContent).toContain("mode: container");
    expect(capturedContent).not.toContain("mode: os");
  });
});
