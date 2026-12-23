import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

vi.mock("smolmachines", () => ({
  Machine: {
    localAvailability: () => ({
      available: false,
      code: "KVM_UNAVAILABLE",
      reason: "no engine in test",
    }),
  },
}));

import containerExtension from "../index.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

function makeFakePi() {
  const handlers = new Map<string, Handler>();
  const pi = {
    on: vi.fn((event: string, handler: Handler) => {
      handlers.set(event, handler);
    }),
    registerTool: vi.fn(),
    registerCommand: vi.fn(),
    events: { emit: vi.fn() },
  } as unknown as ExtensionAPI;
  return { pi, handlers };
}

function makeCtx() {
  return {
    cwd: "/tmp",
    isProjectTrusted: () => true,
    ui: {
      setStatus: vi.fn(),
      notify: vi.fn(),
      theme: { fg: (_color: string, text: string) => text },
    },
    shutdown: vi.fn(),
  };
}

describe("startup with an unbootable container", () => {
  it("session_start fails the session closed", async () => {
    const { pi, handlers } = makeFakePi();
    containerExtension(pi);
    const ctx = makeCtx();
    await expect(handlers.get("session_start")!({ reason: "startup" }, ctx)).rejects.toThrow(
      "smolvm cannot run on this host (KVM_UNAVAILABLE)",
    );
    expect(ctx.ui.notify).toHaveBeenCalledWith(
      expect.stringContaining("refusing to run unsandboxed"),
      "error",
    );
    expect(ctx.shutdown).toHaveBeenCalledTimes(1);
  });

  it("before_agent_start fails the session closed without a rewritten prompt", async () => {
    const { pi, handlers } = makeFakePi();
    containerExtension(pi);
    const ctx = makeCtx();
    await expect(
      handlers.get("before_agent_start")!(
        { systemPrompt: "prompt", systemPromptOptions: { skills: [] } },
        ctx,
      ),
    ).rejects.toThrow("smolvm cannot run on this host (KVM_UNAVAILABLE)");
    expect(ctx.shutdown).toHaveBeenCalledTimes(1);
  });
});
