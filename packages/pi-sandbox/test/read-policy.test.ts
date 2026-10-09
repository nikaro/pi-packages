import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import extension from "../src/extension.ts";

type Handler = (event: any, ctx: ExtensionContext) => any;

/**
 * The tool_call read policy needs no sandbox setup, so a mock API and an
 * isolated agent dir (its sandbox.json drives the config) are enough.
 */
function harness(filesystem: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), "pi-sandbox-read-"));
  const agentDir = join(root, "agent");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "sandbox.json"), JSON.stringify({ enabled: true, filesystem }));
  const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;

  let toolCall: Handler | undefined;
  const api = {
    on: (name: string, handler: Handler) => {
      if (name === "tool_call") toolCall = handler;
    },
    registerTool: () => {},
    registerCommand: () => {},
    registerFlag: () => {},
    registerShortcut: () => {},
    getFlag: () => false,
  } as unknown as ExtensionAPI;
  extension(api);
  const ctx = { cwd: root, isProjectTrusted: () => true } as unknown as ExtensionContext;

  return {
    async read(path: string) {
      return toolCall!(
        { type: "tool_call", toolCallId: "t1", toolName: "read", input: { path } },
        ctx,
      );
    },
    root,
    cleanup() {
      if (originalAgentDir === undefined) {
        delete process.env.PI_CODING_AGENT_DIR;
      } else {
        process.env.PI_CODING_AGENT_DIR = originalAgentDir;
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe("tool_call read policy", () => {
  let h: ReturnType<typeof harness> | undefined;

  afterEach(() => {
    h?.cleanup();
    h = undefined;
  });

  it("allows everything when denyRead is empty", async () => {
    h = harness({ denyRead: [], allowRead: [], allowWrite: [] });
    expect(await h.read("/etc/hosts")).toBeUndefined();
    expect(await h.read(join(h.root, "notes.txt"))).toBeUndefined();
  });

  it("blocks reads inside denyRead outside allowRead and write roots", async () => {
    h = harness({ denyRead: ["/etc"], allowRead: [], allowWrite: [] });
    const blocked = await h.read("/etc/hosts");
    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toContain("/etc/hosts");
    expect(await h.read("/usr/lib/libc.dylib")).toBeUndefined();
  });

  it("re-exposes paths inside a deny via allowRead", async () => {
    h = harness({ denyRead: ["/etc"], allowRead: ["/etc/hosts"], allowWrite: [] });
    expect(await h.read("/etc/hosts")).toBeUndefined();
    const blocked = await h.read("/etc/hosts.allow");
    expect(blocked?.block).toBe(true);
  });

  it("re-exposes paths inside a deny via allowWrite", async () => {
    h = harness({ denyRead: ["/etc"], allowRead: [], allowWrite: ["/etc"] });
    expect(await h.read("/etc/hosts")).toBeUndefined();
  });
});
