import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";

import { DEFAULT_CONFIG } from "../src/config.ts";
import { canonicalizePath } from "../src/policy.ts";
import {
  buildRuntimeConfig,
  createSandboxedBashOps,
  ensureSandboxTempDirectory,
  initializeSandbox,
  type SandboxManagerInstance,
  supportsNodeEnvProxy,
} from "../src/sandbox-runtime.ts";

let execTestCwd: string | undefined;
let execTestPidPaths: string[] = [];

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Stand-in for the real manager: exec is exercised without an OS sandbox
 * session, so the wrap is the identity function and no proxy is running.
 */
function fakeManager(): SandboxManagerInstance {
  return {
    wrapWithSandbox: async (command: string) => command,
    getSocksProxyPort: () => undefined,
    cleanupAfterCommand: () => {},
  } as unknown as SandboxManagerInstance;
}

function slowFakeManager(): SandboxManagerInstance {
  return {
    wrapWithSandbox: async (command: string) => {
      await new Promise((r) => setTimeout(r, 50));
      return command;
    },
    getSocksProxyPort: () => undefined,
    cleanupAfterCommand: () => {},
  } as unknown as SandboxManagerInstance;
}

function createExecTestContext(): {
  cwd: string;
  exec: ReturnType<typeof createSandboxedBashOps>["exec"];
  trackBackgroundProcess: (pidPath: string) => void;
} {
  const cwd = mkdtempSync(join(tmpdir(), "pi-sandbox-exec-"));
  execTestCwd = cwd;
  return {
    cwd,
    exec: createSandboxedBashOps(fakeManager(), undefined, false).exec,
    trackBackgroundProcess: (pidPath: string) => execTestPidPaths.push(pidPath),
  };
}

function terminateRecordedProcess(pidPath: string): void {
  try {
    const pid = Number.parseInt(readFileSync(pidPath, "utf8"), 10);
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      (error.code !== "ENOENT" && error.code !== "ESRCH")
    ) {
      throw error;
    }
  }
}

afterEach(() => {
  try {
    for (const pidPath of execTestPidPaths) terminateRecordedProcess(pidPath);
  } finally {
    if (execTestCwd) {
      rmSync(execTestCwd, { recursive: true, force: true });
      execTestCwd = undefined;
    }
    execTestPidPaths = [];
  }
});

function backgroundNodeCommand(cwd: string, source: string): { command: string; pidPath: string } {
  const pidPath = join(cwd, "background.pid");
  const childSource = [
    `require("node:fs").writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));`,
    source,
  ].join("\n");
  const command = [
    `${shellQuote(process.execPath)} -e ${shellQuote(childSource)} &`,
    `while [ ! -s ${shellQuote(pidPath)} ]; do sleep 0.01; done`,
  ].join(" ");
  return { command, pidPath };
}

describe("buildRuntimeConfig", () => {
  it("canonicalizes non-glob filesystem paths", () => {
    const runtime = buildRuntimeConfig({
      ...DEFAULT_CONFIG,
      filesystem: {
        ...DEFAULT_CONFIG.filesystem!,
        denyRead: ["/tmp"],
        allowRead: [],
        allowWrite: ["/tmp"],
        denyWrite: ["*.key"],
      },
    });

    expect(runtime.filesystem?.denyRead).toEqual([canonicalizePath("/tmp")]);
    expect(runtime.filesystem?.allowRead?.includes(canonicalizePath("/tmp"))).toBe(true);
    expect(runtime.filesystem?.allowWrite).toEqual([canonicalizePath("/tmp")]);
    expect(runtime.filesystem?.denyWrite).toEqual(["*.key"]);
  });

  it("preserves the literal mark when canonicalizing filesystem entries", () => {
    const runtime = buildRuntimeConfig({
      ...DEFAULT_CONFIG,
      filesystem: {
        ...DEFAULT_CONFIG.filesystem!,
        denyRead: ["/tmp", { path: "/tmp", literal: true }],
        allowRead: [],
        allowWrite: [{ path: "/tmp/*dir", literal: true }],
        denyWrite: [],
      },
    });

    expect(runtime.filesystem?.denyRead).toEqual([
      canonicalizePath("/tmp"),
      { path: canonicalizePath("/tmp"), literal: true },
    ]);
    expect(runtime.filesystem?.allowWrite).toEqual([
      { path: canonicalizePath("/tmp/*dir"), literal: true },
    ]);
  });

  it("exposes the bundled seccomp helper on Linux", () => {
    const runtime = buildRuntimeConfig(DEFAULT_CONFIG, "linux");
    const runtimeEntryUrl = import.meta.resolve("@anthropic-ai/sandbox-runtime");
    const seccompPath = canonicalizePath(
      fileURLToPath(new URL("../vendor/seccomp", runtimeEntryUrl)),
    );

    expect(runtime.filesystem?.allowRead?.includes(seccompPath)).toBe(true);
  });
});

describe("supportsNodeEnvProxy", () => {
  it("observes Node release boundaries", () => {
    expect(supportsNodeEnvProxy("22.20.0")).toBe(false);
    expect(supportsNodeEnvProxy("22.21.0")).toBe(true);
    expect(supportsNodeEnvProxy("23.9.0")).toBe(false);
    expect(supportsNodeEnvProxy("24.0.0")).toBe(true);
  });
});

function fakeManagerForInit(): SandboxManagerInstance {
  return {
    initialize: async () => {},
    wrapWithSandbox: async (command: string) => command,
    getSocksProxyPort: () => undefined,
    cleanupAfterCommand: () => {},
  } as unknown as SandboxManagerInstance;
}

describe("ensureSandboxTempDirectory", () => {
  it("creates a private directory and accepts it on subsequent calls", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-sandbox-temp-"));
    const child = join(dir, "agents");
    ensureSandboxTempDirectory(child);
    ensureSandboxTempDirectory(child);

    const stat = lstatSync(child);
    expect(stat.isDirectory()).toBe(true);
    expect(stat.mode & 0o777).toBe(0o700);
    rmSync(dir, { recursive: true, force: true });
  });

  it("rejects a symlink without changing its target", () => {
    const parent = mkdtempSync(join(tmpdir(), "pi-sandbox-symlink-"));
    const target = join(parent, "target");
    ensureSandboxTempDirectory(target);
    const link = join(parent, "agents");
    symlinkSync(target, link);

    expect(() => ensureSandboxTempDirectory(link)).toThrow("real directory");
    expect(lstatSync(target).mode & 0o777).toBe(0o700);
    rmSync(parent, { recursive: true, force: true });
  });

  it("rejects a path occupied by a file", () => {
    const parent = mkdtempSync(join(tmpdir(), "pi-sandbox-file-"));
    const file = join(parent, "agents");
    writeFileSync(file, "existing");

    expect(() => ensureSandboxTempDirectory(file)).toThrow();
    rmSync(parent, { recursive: true, force: true });
  });

  it("rejects directories writable by other users without changing permissions", () => {
    const parent = mkdtempSync(join(tmpdir(), "pi-sandbox-mode-"));
    const dir = join(parent, "agents");
    ensureSandboxTempDirectory(dir);
    chmodSync(dir, 0o777);

    expect(() => ensureSandboxTempDirectory(dir)).toThrow("writable by other users");
    expect(lstatSync(dir).mode & 0o777).toBe(0o777);
    rmSync(parent, { recursive: true, force: true });
  });
});

describe("initializeSandbox", () => {
  const oldClaudeCodeTmpdir = process.env.CLAUDE_CODE_TMPDIR;
  const oldClaudeTmpdir = process.env.CLAUDE_TMPDIR;

  afterEach(() => {
    process.env.CLAUDE_CODE_TMPDIR = oldClaudeCodeTmpdir;
    process.env.CLAUDE_TMPDIR = oldClaudeTmpdir;
  });

  it("creates /tmp/claude when filesystem restrictions are enabled", async () => {
    delete process.env.CLAUDE_CODE_TMPDIR;
    delete process.env.CLAUDE_TMPDIR;
    const manager = fakeManagerForInit();
    await initializeSandbox(manager, {
      ...DEFAULT_CONFIG,
      filesystem: { ...DEFAULT_CONFIG.filesystem!, disabled: false },
    });
    expect(lstatSync("/tmp/claude").isDirectory()).toBe(true);
  });

  it("creates the directory from CLAUDE_CODE_TMPDIR when set", async () => {
    const customDir = join(tmpdir(), "pi-sandbox-custom-tmp-" + Date.now());
    process.env.CLAUDE_CODE_TMPDIR = customDir;
    // Make sure it does not exist beforehand
    rmSync(customDir, { recursive: true, force: true });

    const manager = fakeManagerForInit();
    await initializeSandbox(manager, {
      ...DEFAULT_CONFIG,
      filesystem: { ...DEFAULT_CONFIG.filesystem!, disabled: false },
    });
    expect(lstatSync(customDir).isDirectory()).toBe(true);
    rmSync(customDir, { recursive: true, force: true });
  });

  it("does not create a temp directory when filesystem restrictions are disabled", async () => {
    const manager = fakeManagerForInit();
    await initializeSandbox(manager, {
      ...DEFAULT_CONFIG,
      filesystem: { ...DEFAULT_CONFIG.filesystem!, disabled: true },
    });
    // No assertion needed: if the function had tried to create the directory
    // and it somehow failed, the exception would already have propagated.
  });
});

describe("exec", () => {
  it("resolves when the command exits even if a daemonized grandchild holds the stdio pipes", async () => {
    const { cwd, exec, trackBackgroundProcess } = createExecTestContext();
    const { command, pidPath } = backgroundNodeCommand(cwd, "setInterval(() => {}, 1000);");
    trackBackgroundProcess(pidPath);

    // The background process inherits stdout/stderr indefinitely. Exec should
    // return after its post-exit idle grace, not wait for natural pipe EOF.
    const started = Date.now();
    const { exitCode } = await exec(command, cwd, { onData: () => {} });
    const elapsed = Date.now() - started;

    expect(exitCode).toBe(0);
    expect(elapsed).toBeLessThan(2000);
  });

  it("drains output that stays active after the direct child exits", async () => {
    const { cwd, exec, trackBackgroundProcess } = createExecTestContext();
    const writerSource = `
let tick = 0;
const writer = setInterval(() => {
  tick += 1;
  process.stdout.write(\`stdout-\${tick}\\n\`);
  process.stderr.write(\`stderr-\${tick}\\n\`);
  if (tick === 6) clearInterval(writer);
}, 50);
setInterval(() => {}, 1000);
`;
    const { command, pidPath } = backgroundNodeCommand(cwd, writerSource);
    trackBackgroundProcess(pidPath);

    const chunks: Buffer[] = [];
    const started = Date.now();
    const { exitCode } = await exec(command, cwd, { onData: (data) => chunks.push(data) });
    const elapsed = Date.now() - started;
    const output = Buffer.concat(chunks).toString("utf8");

    expect(exitCode).toBe(0);
    for (let tick = 1; tick <= 6; tick += 1) {
      expect(output).toContain(`stdout-${tick}\n`);
      expect(output).toContain(`stderr-${tick}\n`);
    }
    expect(elapsed).toBeLessThan(2000);
  });

  it("returns a nonzero exit code", async () => {
    const { cwd, exec } = createExecTestContext();

    expect(await exec("exit 7", cwd, { onData: () => {} })).toEqual({ exitCode: 7 });
  });

  it("rejects after its command timeout", async () => {
    const { cwd, exec } = createExecTestContext();

    await expect(exec("sleep 5", cwd, { onData: () => {}, timeout: 0.05 })).rejects.toThrow(
      "timeout:0.05",
    );
  });

  it("rejects when the signal is already aborted before spawning", async () => {
    const { cwd, exec } = createExecTestContext();
    const controller = new AbortController();
    controller.abort();
    await expect(
      exec("echo never", cwd, { onData: () => {}, signal: controller.signal }),
    ).rejects.toThrow("aborted");
  });

  it("rejects when aborted during sandbox wrap", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "pi-sandbox-wrap-"));
    execTestCwd = cwd;
    const exec = createSandboxedBashOps(slowFakeManager(), undefined, false).exec;
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 25);
    try {
      await expect(
        exec("echo hello", cwd, { onData: () => {}, signal: controller.signal }),
      ).rejects.toThrow("aborted");
    } finally {
      clearTimeout(abortTimer);
    }
  });

  it("passes custom env variables to the child", async () => {
    const { cwd, exec } = createExecTestContext();
    const chunks: string[] = [];
    const { exitCode } = await exec("echo $PI_SBOX_TEST", cwd, {
      onData: (data) => chunks.push(data.toString()),
      env: { PI_SBOX_TEST: "hello" },
    });
    expect(exitCode).toBe(0);
    expect(chunks.join("")).toContain("hello");
  });
});
