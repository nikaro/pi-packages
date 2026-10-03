import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import extension from "../src/extension.ts";

type Handler = (event: any, ctx: ExtensionContext) => any;

let sandboxExecAvailable: boolean | undefined;

/**
 * The test drives the real ASRT manager, which needs sandbox-exec. Restricted
 * environments may ship the binary but block its execution, hence a probe
 * rather than an existsSync check.
 */
function sandboxExecWorks(): boolean {
  if (sandboxExecAvailable === undefined) {
    const probe = spawnSync(
      "/usr/bin/sandbox-exec",
      ["-f", "(version 1)(allow default)", "/bin/echo", "ok"],
      { timeout: 5000 },
    );
    sandboxExecAvailable = probe.status === 0;
  }
  return sandboxExecAvailable;
}

function session(cwd: string) {
  const handlers = new Map<string, Handler>();
  let bash: Parameters<ExtensionAPI["registerTool"]>[0] | undefined;
  const errors: string[] = [];
  const api = {
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerTool: (tool: typeof bash) => {
      if (tool?.name === "bash") bash = tool;
    },
    registerFlag: () => {},
    registerShortcut: () => {},
    registerCommand: () => {},
    getFlag: () => false,
  } as unknown as ExtensionAPI;
  const ctx = {
    cwd,
    hasUI: false,
    ui: {
      notify: (message: string, level: string) => {
        if (level === "error") errors.push(message);
      },
      setStatus: () => {},
      theme: { fg: (_color: string, text: string) => text },
    },
  } as unknown as ExtensionToolContext;
  extension(api);
  return {
    async start() {
      await handlers.get("session_start")!({ reason: "startup" }, ctx);
      expect(errors).toEqual([]);
    },
    async shutdown() {
      await handlers.get("session_shutdown")!({ reason: "quit" }, ctx);
    },
    async bash(command: string) {
      const result = await bash!.execute(
        "test",
        { command, timeout: 5 },
        undefined,
        undefined,
        ctx,
      );
      return result.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
    },
    async userBash(command: string) {
      const result = await handlers.get("user_bash")!({ command, cwd }, ctx);
      expect(result.operations).toBeTruthy();
      let output = "";
      const execution = await result.operations.exec(command, cwd, {
        timeout: 5,
        env: { ...process.env },
        onData: (data: Buffer) => {
          output += data.toString();
        },
      });
      expect(execution.exitCode).toBe(0);
      return output;
    },
  };
}

const darwinWithSandbox = () => process.platform === "darwin" && sandboxExecWorks();

describe("session isolation", () => {
  const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
  let root: string;
  let session_: ReturnType<typeof session> | undefined;

  afterEach(async () => {
    try {
      // Shut down even when an assertion failed, so the sandbox manager and its
      // ssh proxy do not outlive the test run.
      await session_?.shutdown();
    } finally {
      session_ = undefined;
      if (originalAgentDir === undefined) {
        delete process.env.PI_CODING_AGENT_DIR;
      } else {
        process.env.PI_CODING_AGENT_DIR = originalAgentDir;
      }
      if (root) rmSync(root, { recursive: true, force: true });
    }
  });

  it(
    "runs sandboxed with the ssh proxy and shares the user-shell session",
    { timeout: 15000 },
    async (ctx) => {
      ctx.skip(!darwinWithSandbox(), "sandbox-exec unavailable");
      root = mkdtempSync(join(tmpdir(), "pi-sandbox-sessions-"));
      process.env.PI_CODING_AGENT_DIR = join(root, "agent");
      mkdirSync(process.env.PI_CODING_AGENT_DIR);
      writeFileSync(
        join(process.env.PI_CODING_AGENT_DIR, "sandbox.json"),
        JSON.stringify({
          enabled: true,
          sandboxUserShell: true,
          network: { allowedDomains: ["localhost"], deniedDomains: [] },
          filesystem: { denyRead: [], allowRead: [], allowWrite: [root], denyWrite: [] },
        }),
      );
      session_ = session(root);
      await session_.start();
      const command = `printf '%s' "$GIT_SSH_COMMAND"`;
      const proxyCommand = await session_.bash(command);
      expect(proxyCommand).toMatch(/ProxyCommand/);
      expect(await session_.bash(command)).toBe(proxyCommand);
      expect(await session_.userBash(command)).toBe(proxyCommand);
    },
  );
});
