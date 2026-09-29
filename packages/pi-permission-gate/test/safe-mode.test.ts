import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import permissionGate from "../index.ts";
import { PERMISSION_GATE_READY } from "../types.ts";

// setup.ts points PI_CODING_AGENT_DIR at a throwaway dir; the gate loads its
// global config from there
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR;
if (!AGENT_DIR) throw new Error("PI_CODING_AGENT_DIR must be set by setup.ts");

const GLOBAL_CONFIG = join(AGENT_DIR, "permissions.json");

interface Harness {
  /** Run one bash tool call through the gate and return its result. */
  runToolCall: (command: string) => Promise<unknown>;
  /** Invoke a registered slash command, as the user would. */
  runCommand: (name: string) => Promise<void>;
  /** Current text of the gate's permanent status bar indicator. */
  status: () => string | undefined;
  authorizerCalls: () => number;
}

/**
 * Load the gate through a stub ExtensionAPI with an authorizer registered on
 * the ready event, as a companion extension would. The authorizer always
 * answers allow and counts its calls.
 */
function startGate(safeFlag: boolean): Harness {
  writeFileSync(
    GLOBAL_CONFIG,
    JSON.stringify({
      authorizerChain: ["auto-review"],
      permission: { bash: { "*": "ask", "git status": "allow" } },
    }),
  );

  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
  const statuses = new Map<string, string | undefined>();
  let calls = 0;
  const pi = {
    registerFlag: (_name: string, _options: unknown) => {},
    registerCommand: (
      name: string,
      options: { handler: (args: string, ctx: unknown) => Promise<void> },
    ) => {
      commands.set(name, options.handler);
    },
    getFlag: (name: string) => (name === "safe" ? safeFlag : undefined),
    on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      handlers.set(event, handler);
    },
    events: {
      emit: (event: string, payload: unknown) => {
        if (event !== PERMISSION_GATE_READY) return;
        const ready = payload as {
          registerAuthorizer: (name: string, authorizer: unknown) => void;
        };
        ready.registerAuthorizer("auto-review", () => {
          calls++;
          return { kind: "allow" };
        });
      },
    },
  };
  permissionGate(pi as unknown as ExtensionAPI);

  const ctx = {
    cwd: mkdtempSync(join(tmpdir(), "pi-gate-safe-proj-")),
    isProjectTrusted: () => false,
    hasUI: true,
    sessionManager: { getSessionId: () => "test-session" },
    ui: {
      notify: () => {},
      setStatus: (key: string, text: string | undefined) => {
        statuses.set(key, text);
      },
    },
  };

  const sessionStart = handlers.get("session_start");
  const toolCall = handlers.get("tool_call");
  if (!sessionStart || !toolCall) throw new Error("gate did not register its handlers");
  sessionStart(undefined, ctx);

  const safeCommand = commands.get("safe");
  if (!safeCommand) throw new Error("gate did not register the /safe command");

  return {
    runToolCall: (command: string) =>
      toolCall(
        { type: "tool_call", toolCallId: "t1", toolName: "bash", input: { command } },
        ctx,
      ) as Promise<unknown>,
    runCommand: (name: string) => commands.get(name)!("", ctx),
    status: () => statuses.get("pi-permission-gate"),
    authorizerCalls: () => calls,
  };
}

afterAll(() => {
  rmSync(GLOBAL_CONFIG, { force: true });
});

describe("--safe flag", () => {
  it("shows the armed authorizer in the status bar and answers asks", async () => {
    const gate = startGate(false);
    expect(gate.status()).toBe("\u{f0791}\u2009auto-review");
    const result = await gate.runToolCall("deploy prod");
    expect(result).toEqual({});
    expect(gate.authorizerCalls()).toBe(1);
  });

  it("shows a greyed manual-review and skips the chain when on", async () => {
    const gate = startGate(true);
    expect(gate.status()).toBe("\x1b[90m\u{f0791}\u2009manual-review\x1b[39m");
    const result = (await gate.runToolCall("deploy prod")) as {
      block?: boolean;
      reason?: string;
    };
    expect(gate.authorizerCalls()).toBe(0);
    expect(result.block).toBe(true);
    expect(result.reason).toContain("rejected");
  });

  it("still lets allow rules pass when on", async () => {
    const gate = startGate(true);
    const result = await gate.runToolCall("git status");
    expect(result).toEqual({});
    expect(gate.authorizerCalls()).toBe(0);
  });

  it("toggles with /safe mid-session", async () => {
    const gate = startGate(false);

    // Off -> on: the authorizer stops answering, the indicator flips to manual
    await gate.runCommand("safe");
    let result = (await gate.runToolCall("deploy prod")) as { block?: boolean };
    expect(gate.authorizerCalls()).toBe(0);
    expect(result.block).toBe(true);
    expect(gate.status()).toBe("\x1b[90m\u{f0791}\u2009manual-review\x1b[39m");

    // On -> off: the authorizer answers again, the indicator is back
    await gate.runCommand("safe");
    result = (await gate.runToolCall("deploy prod")) as { block?: boolean };
    expect(gate.authorizerCalls()).toBe(1);
    expect(result).toEqual({});
    expect(gate.status()).toBe("\u{f0791}\u2009auto-review");
  });
});
