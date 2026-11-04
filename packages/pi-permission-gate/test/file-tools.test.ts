import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import permissionGate from "../index.ts";

// setup.ts points PI_CODING_AGENT_DIR at a throwaway dir; the gate loads its
// global config from there
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR;
if (!AGENT_DIR) throw new Error("PI_CODING_AGENT_DIR must be set by setup.ts");

const GLOBAL_CONFIG = join(AGENT_DIR, "permissions.json");

/**
 * Load the gate through a stub ExtensionAPI with a config that allows
 * everything except dotenv paths, then run file-tool calls through the
 * tool_call handler.
 */
function startGate() {
  writeFileSync(
    GLOBAL_CONFIG,
    JSON.stringify({
      permission: {
        "*": "allow",
        path: { "*": "allow", "*.env*": { action: "deny", reason: "No dotenv access" } },
      },
    }),
  );

  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const pi = {
    registerCommand: () => {},
    on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      handlers.set(event, handler);
    },
    events: { emit: () => {} },
  };
  permissionGate(pi as unknown as ExtensionAPI);

  const ctx = {
    cwd: mkdtempSync(join(tmpdir(), "pi-gate-files-proj-")),
    isProjectTrusted: () => false,
    hasUI: false,
    sessionManager: { getSessionId: () => "test-session" },
    ui: { notify: () => {}, setStatus: () => {} },
  };

  const sessionStart = handlers.get("session_start");
  const toolCall = handlers.get("tool_call");
  if (!sessionStart || !toolCall) throw new Error("gate did not register its handlers");
  sessionStart(undefined, ctx);

  return {
    cwd: ctx.cwd,
    runFileTool: (toolName: string, input: Record<string, unknown>) =>
      toolCall({ type: "tool_call", toolCallId: "t1", toolName, input }, ctx) as Promise<unknown>,
  };
}

afterAll(() => {
  rmSync(GLOBAL_CONFIG, { force: true });
});

describe("file tools on the path surface", () => {
  it("denies read of a dotenv path", async () => {
    const gate = startGate();
    const result = (await gate.runFileTool("read", { path: join(gate.cwd, ".env") })) as {
      block?: boolean;
      reason?: string;
    };
    expect(result.block).toBe(true);
    expect(result.reason).toBe("No dotenv access");
  });

  it("denies grep with an explicit dotenv path", async () => {
    const gate = startGate();
    const result = (await gate.runFileTool("grep", {
      pattern: "SECRET",
      path: join(gate.cwd, ".env"),
    })) as { block?: boolean; reason?: string };
    expect(result.block).toBe(true);
    expect(result.reason).toBe("No dotenv access");
  });

  it("checks grep without a path against the working directory", async () => {
    const gate = startGate();
    // No path: defaults to ".", i.e. the project root, which the allow rule covers
    const result = await gate.runFileTool("grep", { pattern: "TODO" });
    expect(result).toEqual({});
  });

  it("allows grep of an ordinary path", async () => {
    const gate = startGate();
    const result = await gate.runFileTool("grep", { pattern: "TODO", path: join(gate.cwd, "src") });
    expect(result).toEqual({});
  });
});
