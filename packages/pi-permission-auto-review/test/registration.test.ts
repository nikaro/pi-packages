import { describe, expect, it } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

describe("auto-review registration", () => {
  const events = new Map<string, Array<(data: unknown) => void>>();
  let registered: { name: string; fn: (details: unknown, log: unknown) => unknown } | undefined;

  const mockApi: ExtensionAPI = {
    on: () => {},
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
  });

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
