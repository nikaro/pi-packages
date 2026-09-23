import assert from "node:assert";
import { before, describe, it } from "node:test";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

declare module "node:test" {
  export function before(fn: () => void, options?: { timeout?: number }): void;
}

describe("auto-review registration", () => {
  const events = new Map<string, Array<(data: unknown) => void>>();
  let registered:
    | { name: string; fn: (details: unknown, log: unknown) => unknown }
    | undefined;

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

  before(() => {
    // Import the extension factory dynamically so each test gets a fresh closure
    // We can't easily re-import in node:test, but the factory is stateless across calls
    // except for the module-level closures. Since we only call it once here, this is fine.
  });

  it("registers an authorizer when PERMISSION_GATE_READY is emitted", async () => {
    const factory = await import("../index.ts");
    factory.default(mockApi);

    const handlers = events.get("permission-gate:ready") ?? [];
    assert.strictEqual(handlers.length, 1);

    handlers[0]!({
      sessionId: "test",
      registerAuthorizer: (
        name: string,
        fn: (details: unknown, log: unknown) => unknown,
      ) => {
        registered = { name, fn };
        return () => {};
      },
    });

    assert.strictEqual(registered?.name, "auto-review");
  });

  it("receives 2 arguments when called by the gate (details, log)", async () => {
    assert.ok(registered, "authorizer should be registered");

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

    // Gate calls authorizer with 2 args: (details, log)
    // The old buggy signature expected 3: (details, _query, log)
    // This test verifies the fix: log is actually usable
    const result = registered!.fn(
      { surface: "bash", value: "echo hello" },
      log,
    );

    // doAuthorize calls log.review() on the defer path (model is undefined).
    // With the old 3-arg signature, log would be undefined and this threw.
    const verdict = await Promise.resolve(result);
    assert.ok(verdict);
    assert.strictEqual(logCalls.length, 1);
    assert.strictEqual(logCalls[0]!.event, "permission_auto_review.decision");
  });
});
