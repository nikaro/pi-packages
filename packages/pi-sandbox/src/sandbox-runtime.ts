import type { FilesystemPathEntry, SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";

/** Upstream exposes the manager as a singleton const, so this is its instance type. */
export type SandboxManagerInstance = typeof import("@anthropic-ai/sandbox-runtime").SandboxManager;

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { type BashOperations, getShellConfig } from "@earendil-works/pi-coding-agent";

import { type SandboxConfig } from "./config.ts";
import { canonicalizePath } from "./policy.ts";

const canonicalizeFilesystemPattern = (entry: FilesystemPathEntry): FilesystemPathEntry => {
  const path = typeof entry === "string" ? entry : entry.path;
  // Glob strings are left for the runtime to expand; `literal: true` entries
  // name one concrete path and are resolved like any plain path.
  const canonical = typeof entry === "string" && path.includes("*") ? path : canonicalizePath(path);
  return typeof entry === "string" ? canonical : { path: canonical, literal: true };
};

const canonicalizeFilesystemPatterns = (paths: FilesystemPathEntry[]) => [
  ...new Set(paths.map(canonicalizeFilesystemPattern)),
];

/**
 * Configured write paths must also be readable: the sandbox denies by default,
 * so a write-only grant would leave the command unable to read what it wrote.
 */
function resolveAllowances(config: SandboxConfig): {
  domains: string[];
  readPaths: FilesystemPathEntry[];
  writePaths: FilesystemPathEntry[];
} {
  const writePaths = [...new Set(config.filesystem?.allowWrite ?? [])];
  return {
    domains: [...new Set(config.network?.allowedDomains ?? [])],
    readPaths: [...new Set([...(config.filesystem?.allowRead ?? []), ...writePaths])],
    writePaths,
  };
}

function sandboxRuntimeReadPaths(platform: NodeJS.Platform): string[] {
  if (platform !== "linux") return [];

  // apply-seccomp executes inside the Bubblewrap namespace, so broad rules
  // such as denyRead: ["/home"] must not hide the runtime's bundled helper.
  const runtimeEntryUrl = import.meta.resolve("@anthropic-ai/sandbox-runtime");
  return [fileURLToPath(new URL("../vendor/seccomp", runtimeEntryUrl))];
}

export function buildRuntimeConfig(
  config: SandboxConfig,
  platform: NodeJS.Platform = process.platform,
): SandboxRuntimeConfig {
  const effective = resolveAllowances(config);

  return {
    ...config,
    network: {
      ...config.network,
      allowedDomains: effective.domains,
      deniedDomains: config.network?.deniedDomains ?? [],
    },
    filesystem: {
      disabled: config.filesystem?.disabled,
      denyRead: canonicalizeFilesystemPatterns(config.filesystem?.denyRead ?? []),
      allowRead: canonicalizeFilesystemPatterns([
        ...effective.readPaths,
        ...sandboxRuntimeReadPaths(platform),
      ]),
      allowWrite: canonicalizeFilesystemPatterns(effective.writePaths),
      denyWrite: canonicalizeFilesystemPatterns(config.filesystem?.denyWrite ?? []),
    },
    // Extension-only keys (enabled, sandboxUserShell) ride along and are
    // stripped by the runtime's schema validation at initialize() time.
    enableWeakerNetworkIsolation: config.enableWeakerNetworkIsolation ?? true,
  };
}

/**
 * Ensure the sandbox temporary directory exists and meets security
 * expectations: a real directory owned by the current user, not
 * group- or world-writable.
 *
 * The upstream `@anthropic-ai/sandbox-runtime` sets `TMPDIR=/tmp/claude` when
 * filesystem restrictions are active, but never creates the directory.
 * Tools that validate `TMPDIR` existence (e.g. `flutter test`) fail if the
 * path is absent. This helper closes the gap.
 */
export function ensureSandboxTempDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.()) {
    throw new Error(
      `Sandbox temporary path must be a real directory owned by the current user: ${directory}`,
    );
  }
  if ((stat.mode & 0o022) !== 0) {
    throw new Error(
      `Sandbox temporary directory must not be writable by other users: ${directory}`,
    );
  }
}

export async function initializeSandbox(
  manager: SandboxManagerInstance,
  config: SandboxConfig,
): Promise<void> {
  // The upstream library reads CLAUDE_CODE_TMPDIR / CLAUDE_TMPDIR / /tmp/claude
  // at wrap time to decide what TMPDIR the sandbox child receives, but it
  // never creates that directory.  Mirror its resolution here so we create
  // the *effective* directory, whether the user customized it or not.
  const fsDisabled = config.filesystem?.disabled ?? false;
  if (!fsDisabled && (process.platform === "darwin" || process.platform === "linux")) {
    const effectiveTmpdir =
      process.env.CLAUDE_CODE_TMPDIR || process.env.CLAUDE_TMPDIR || "/tmp/claude";
    ensureSandboxTempDirectory(effectiveTmpdir);
  }
  await manager.initialize(buildRuntimeConfig(config));
}

export function supportsNodeEnvProxy(version: string): boolean {
  const [major, minor] = version.split(".").map(Number);
  return (major === 22 && minor >= 21) || major >= 24;
}

const EXIT_STDIO_GRACE_MS = 100;

/**
 * Wait for a child process to exit without hanging on inherited stdio handles.
 *
 * After exit, keep reading while output is active. If a detached descendant
 * holds the pipes open but leaves them idle, release them after a short grace.
 */
function waitForChildProcess(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let exited = false;
    let exitCode: number | null = null;
    let postExitTimer: NodeJS.Timeout | undefined;
    let stdoutEnded = child.stdout === null;
    let stderrEnded = child.stderr === null;

    const cleanup = () => {
      if (postExitTimer) {
        clearTimeout(postExitTimer);
        postExitTimer = undefined;
      }
      child.removeListener("error", onError);
      child.removeListener("exit", onExit);
      child.removeListener("close", onClose);
      child.stdout?.removeListener("end", onStdoutEnd);
      child.stderr?.removeListener("end", onStderrEnd);
      child.stdout?.removeListener("data", onData);
      child.stderr?.removeListener("data", onData);
    };

    const finalize = (code: number | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve(code);
    };

    const maybeFinalizeAfterExit = () => {
      if (!exited || settled) return;
      if (stdoutEnded && stderrEnded) finalize(exitCode);
    };

    const armIdleTimer = () => {
      if (postExitTimer) clearTimeout(postExitTimer);
      postExitTimer = setTimeout(() => finalize(exitCode), EXIT_STDIO_GRACE_MS);
    };

    const onData = () => {
      if (exited && !settled) armIdleTimer();
    };

    const onStdoutEnd = () => {
      stdoutEnded = true;
      maybeFinalizeAfterExit();
    };

    const onStderrEnd = () => {
      stderrEnded = true;
      maybeFinalizeAfterExit();
    };

    const onError = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const onExit = (code: number | null) => {
      exited = true;
      exitCode = code;
      maybeFinalizeAfterExit();
      if (!settled) armIdleTimer();
    };

    const onClose = (code: number | null) => {
      finalize(code);
    };

    child.stdout?.once("end", onStdoutEnd);
    child.stderr?.once("end", onStderrEnd);
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("error", onError);
    child.once("exit", onExit);
    child.once("close", onClose);
  });
}

export function createSandboxedBashOps(
  manager: SandboxManagerInstance,
  shellPath?: string,
  sshProxy = true,
): BashOperations {
  return {
    async exec(command, cwd, { onData, signal, timeout, env }) {
      if (!existsSync(cwd)) throw new Error(`Working directory does not exist: ${cwd}`);

      if (signal?.aborted) {
        throw new Error("aborted");
      }

      const { shell, args } = getShellConfig(shellPath);

      // OpenSSH does not honor ALL_PROXY, unlike most of the tools that use
      // the sandbox network proxy. Install a shell function so ordinary
      // `ssh host` commands use the runtime's local SOCKS proxy too. This is
      // deliberately opt-in at the config layer, but enabled by default.
      const socksProxyPort = sshProxy ? manager.getSocksProxyPort() : undefined;
      const sshProxyCommand =
        process.platform === "darwin" && socksProxyPort !== undefined
          ? `ssh() { /usr/bin/ssh -o 'ProxyCommand=/usr/bin/nc -X 5 -x localhost:${socksProxyPort} %h %p' "$@"; }; `
          : "";
      const wrappedCommand = await manager.wrapWithSandbox(`${sshProxyCommand}${command}`, shell);

      const child = spawn(shell, [...args, wrappedCommand], {
        cwd,
        env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const killProcessGroup = () => {
        if (!child.pid) return;
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      };

      if (signal?.aborted) {
        killProcessGroup();
        throw new Error("aborted");
      }
      signal?.addEventListener("abort", killProcessGroup, { once: true });

      let timedOut = false;
      let timeoutHandle: NodeJS.Timeout | undefined;

      if (timeout !== undefined && timeout > 0) {
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          killProcessGroup();
        }, timeout * 1000);
      }

      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);

      try {
        const exitCode = await waitForChildProcess(child);
        if (signal?.aborted) throw new Error("aborted");
        if (timedOut) throw new Error(`timeout:${timeout}`);
        return { exitCode };
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        signal?.removeEventListener("abort", killProcessGroup);
        manager.cleanupAfterCommand();
      }
    },
  };
}
