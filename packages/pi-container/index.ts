/**
 * Runs pi's bash tool and user `!` commands inside a container, instead of on
 * the host.
 *
 * The host working directory is bind-mounted at /workspace and file changes
 * write through to the host. The read/write/edit/ls/find/grep tools stay
 * host-side and operate on the same working directory, so only command
 * execution is sandboxed. The container uses its default network — no TLS
 * interception, no injected certificate authorities, no proxy environment
 * variables.
 *
 * Runtimes (default: Apple container, docker as fallback):
 *   - Apple container: macOS 26+ on Apple silicon, `container system start`
 *   - Docker: any running Docker daemon (Docker Desktop, colima, OrbStack, …)
 */

import { randomUUID } from "node:crypto";
import path from "node:path";
import { spawn } from "node:child_process";
import type { BashOperations } from "@earendil-works/pi-coding-agent";
import { createBashTool } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const GUEST_WORKSPACE = "/workspace";
export const DEFAULT_IMAGE = "node:24-alpine";
export const DEFAULT_RUNTIME = "container" as const;
const STATUS_KEY = "container";

// Nerd Font closed lock, green while the container boundary is active — same
// glyph the previous Gondolin VM indicator used.
const ICON_LOCK = "\uf023";
const GREEN = "\x1b[32m";
const RESET = "\x1b[39m";

function stripAtPrefix(value: string): string {
  return value.startsWith("@") ? value.slice(1) : value;
}

function toPosix(value: string): string {
  return value.split(path.sep).join(path.posix.sep);
}

export function isInsideHostPath(root: string, value: string): boolean {
  const relativePath = path.relative(root, value);
  return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

export function hostPathToGuest(localCwd: string, hostPath: string): string {
  const relativePath = path.relative(localCwd, hostPath);
  if (!isInsideHostPath(localCwd, hostPath)) return toPosix(hostPath);
  return relativePath ? path.posix.join(GUEST_WORKSPACE, toPosix(relativePath)) : GUEST_WORKSPACE;
}

export function toGuestPath(localCwd: string, inputPath: string): string {
  const trimmed = stripAtPrefix(inputPath.trim());
  if (!trimmed) return GUEST_WORKSPACE;
  if (path.isAbsolute(trimmed)) {
    if (isInsideHostPath(localCwd, trimmed)) return hostPathToGuest(localCwd, trimmed);
    return path.posix.resolve("/", toPosix(trimmed));
  }
  return path.posix.resolve(GUEST_WORKSPACE, toPosix(trimmed));
}

/**
 * Env vars pinned to container paths. The host's TMPDIR/HOME (e.g.
 * /var/folders/... or /Users/... on macOS) do not exist inside the container
 * and break tools that honor them, so they are pinned to container-shaped
 * paths under the probed container home.
 */
const CONTAINER_ENV_DROP = new Set(["PATH", "SHELL", "PWD", "OLDPWD", "SHLVL"]);

export function sanitizeContainerEnv(
  env: NodeJS.ProcessEnv | undefined,
  guestHome = "/root",
): Record<string, string> | undefined {
  if (!env) return undefined;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string") continue;
    if (key === "TMPDIR") {
      result[key] = "/tmp";
    } else if (key === "HOME") {
      result[key] = guestHome;
    } else if (!CONTAINER_ENV_DROP.has(key) && !key.startsWith("XDG_")) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * `-e` flags for a host env. PATH is intentionally not forwarded: the image's
 * PATH must win (host paths like /opt/homebrew/bin do not exist in the
 * container), so the exec command runs through `sh -lc`, which re-derives
 * PATH from the container profile.
 */
export function containerEnvArgs(
  env: NodeJS.ProcessEnv | undefined,
  guestHome = "/root",
): string[] {
  const sanitized = sanitizeContainerEnv(env, guestHome);
  if (!sanitized) return [];
  return Object.entries(sanitized).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
}

/**
 * Container image selector: the PI_CONTAINER_IMAGE env var wins over the
 * "containerImage" setting in settings.json; otherwise the default applies.
 */
export function resolveImage(env: NodeJS.ProcessEnv, settings: Record<string, unknown>): string {
  const fromEnv = env.PI_CONTAINER_IMAGE?.trim();
  if (fromEnv) return fromEnv;
  const fromSettings = settings.containerImage;
  return typeof fromSettings === "string" && fromSettings.trim()
    ? fromSettings.trim()
    : DEFAULT_IMAGE;
}

export type ContainerRuntime = "container" | "docker";

/**
 * Runtime selector: the PI_CONTAINER_RUNTIME env var wins over the
 * "containerRuntime" setting in settings.json; unknown values fall back to
 * the default.
 */
export function resolveRuntime(
  env: NodeJS.ProcessEnv,
  settings: Record<string, unknown>,
): ContainerRuntime {
  const fromEnv = env.PI_CONTAINER_RUNTIME?.trim().toLowerCase();
  if (fromEnv === "container" || fromEnv === "docker") return fromEnv;
  const fromSettings = settings.containerRuntime;
  if (fromSettings === "container" || fromSettings === "docker") return fromSettings;
  return DEFAULT_RUNTIME;
}

type RuntimeProfile = {
  binary: string;
  /** Friendly error when the CLI binary itself is missing. */
  missingBinaryMessage: string;
  /** CLI args that force-remove a container, running or not. */
  removeArgs(name: string): string[];
  /** CLI stderr markers for a container/runtime service that went away mid-session. */
  isStaleError(stderr: string): boolean;
};

const RUNTIME_PROFILES: Record<ContainerRuntime, RuntimeProfile> = {
  container: {
    binary: "container",
    missingBinaryMessage:
      "Apple container CLI not found — install it (macOS 26+ on Apple silicon) and run `container system start`",
    removeArgs: (name) => ["delete", "--force", name],
    isStaleError: (stderr) =>
      /no such container|is not running|service is not running/i.test(stderr),
  },
  docker: {
    binary: "docker",
    missingBinaryMessage: "docker binary not found — install Docker or start the Docker daemon",
    removeArgs: (name) => ["rm", "-f", name],
    isStaleError: (stderr) =>
      /No such container|is not running|Cannot connect to the Docker daemon/.test(stderr),
  },
};

/** Whether `stderr` from the runtime CLI reports a container/service that went away. */
export function isStaleContainerError(runtime: ContainerRuntime, stderr: string): boolean {
  return RUNTIME_PROFILES[runtime].isStaleError(stderr);
}

/** Footer status while the container runs: green lock plus the container name. */
export function containerStatusText(containerName: string): string {
  return `${GREEN}${ICON_LOCK} ${containerName}${RESET}`;
}

/**
 * Rewrite the system prompt's host cwd to the container view. The pi package
 * docs paths stay host paths: the file tools run host-side and read them
 * directly.
 */
export function rewriteSystemPromptForContainer(systemPrompt: string, localCwd: string): string {
  const hostLine = `Current working directory: ${localCwd}`;
  const containerLine = `Current working directory: ${GUEST_WORKSPACE} (container runtime; host workspace mounted from ${localCwd})`;
  return systemPrompt.includes(hostLine)
    ? systemPrompt.replace(hostLine, containerLine)
    : `${systemPrompt}\n\n${containerLine}`;
}

type CommandResult = { stdout: string; stderr: string; exitCode: number | null };

function runCommand(binary: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "ENOENT"
          ? new Error("container CLI not found")
          : new Error(`failed to launch ${binary}: ${error.message}`),
      );
    });
    child.on("close", (exitCode) => {
      resolve({ stdout, stderr, exitCode });
    });
  });
}

type ExecStreamOptions = {
  onData: (data: Buffer) => void;
  abortSignal: AbortSignal;
};

/**
 * Long-lived container backing one pi session. The workspace is bind-mounted
 * rw at /workspace; everything else in the container is ephemeral.
 */
export class ContainerSandbox {
  readonly name: string;
  readonly image: string;
  readonly localCwd: string;
  readonly runtime: ContainerRuntime;
  shellPath = "/bin/sh";
  guestHome = "/root";
  private started = false;
  private starting?: Promise<void>;
  private readonly bootFn: () => Promise<void>;

  constructor(
    runtime: ContainerRuntime,
    image: string,
    localCwd: string,
    bootFn?: () => Promise<void>,
  ) {
    this.runtime = runtime;
    this.image = image;
    this.localCwd = localCwd;
    this.name = `pi-container-${randomUUID().slice(0, 8)}`;
    this.bootFn = bootFn ?? (() => this.boot());
  }

  private get profile(): RuntimeProfile {
    return RUNTIME_PROFILES[this.runtime];
  }

  /** Boots the container once; later calls return immediately until restart(). */
  async ensure(): Promise<void> {
    if (this.started) return;
    this.starting ??= (async () => {
      await this.bootFn();
      this.started = true;
    })().finally(() => {
      this.starting = undefined;
    });
    await this.starting;
  }

  /** Discards the current container and boots a fresh one. */
  async restart(): Promise<void> {
    this.started = false;
    this.starting = undefined;
    await runCommand(this.profile.binary, this.profile.removeArgs(this.name)).catch(() => {});
    await this.ensure();
  }

  async stop(): Promise<void> {
    this.started = false;
    await runCommand(this.profile.binary, this.profile.removeArgs(this.name)).catch(() => {});
  }

  private async boot(): Promise<void> {
    const started = await runCommand(this.profile.binary, [
      "run",
      "-d",
      "--name",
      this.name,
      "-v",
      `${this.localCwd}:${GUEST_WORKSPACE}`,
      this.image,
      "tail",
      "-f",
      "/dev/null",
    ]);
    if (started.exitCode !== 0) throw new Error(started.stderr.trim() || "container run failed");
    const probe = await runCommand(this.profile.binary, [
      "exec",
      this.name,
      "/bin/sh",
      "-lc",
      'printf "%s|%s" "$(command -v bash || true)" "$HOME"',
    ]);
    if (probe.exitCode !== 0) {
      throw new Error(`failed to probe container shell: ${probe.stderr.trim()}`);
    }
    const [bashPath, home] = probe.stdout.trim().split("|");
    if (bashPath) this.shellPath = bashPath;
    if (home) this.guestHome = home;
  }

  async execStream(
    args: string[],
    options: ExecStreamOptions,
  ): Promise<{ exitCode: number; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.profile.binary, args, { stdio: ["ignore", "pipe", "pipe"] });
      const stderrChunks: Buffer[] = [];
      const onAbort = () => {
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
      };
      child.stdout?.on("data", (chunk: Buffer) => options.onData(chunk));
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrChunks.push(chunk);
        options.onData(chunk);
      });
      if (options.abortSignal.aborted) onAbort();
      else options.abortSignal.addEventListener("abort", onAbort, { once: true });
      child.on("error", (error: NodeJS.ErrnoException) => {
        options.abortSignal.removeEventListener("abort", onAbort);
        reject(
          error.code === "ENOENT"
            ? new Error(this.profile.missingBinaryMessage)
            : new Error(`failed to launch ${this.profile.binary}: ${error.message}`),
        );
      });
      child.on("close", (code, signalName) => {
        options.abortSignal.removeEventListener("abort", onAbort);
        resolve({
          exitCode: code ?? (signalName ? 143 : 1),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
        });
      });
    });
  }
}

function createContainerBashOps(sandbox: ContainerSandbox, localCwd: string): BashOperations {
  return {
    exec: async (command, cwd, { onData, signal, timeout, env }) => {
      if (signal?.aborted) throw new Error("aborted");
      await sandbox.ensure();

      const controller = new AbortController();
      const onAbort = () => controller.abort();
      signal?.addEventListener("abort", onAbort, { once: true });

      let timedOut = false;
      const timer =
        timeout && timeout > 0
          ? setTimeout(() => {
              timedOut = true;
              controller.abort();
            }, timeout * 1000)
          : undefined;

      const args = () => [
        "exec",
        "-w",
        toGuestPath(localCwd, cwd),
        ...containerEnvArgs(env, sandbox.guestHome),
        sandbox.name,
        sandbox.shellPath,
        "-lc",
        command,
      ];

      try {
        let result = await sandbox.execStream(args(), { onData, abortSignal: controller.signal });
        if (result.exitCode !== 0 && isStaleContainerError(sandbox.runtime, result.stderr)) {
          await sandbox.restart();
          result = await sandbox.execStream(args(), { onData, abortSignal: controller.signal });
        }
        return { exitCode: result.exitCode };
      } catch (error) {
        if (signal?.aborted) throw new Error("aborted");
        if (timedOut) throw new Error(`timeout:${timeout}`);
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}

export default function (pi: ExtensionAPI) {
  const localCwd = process.cwd();
  const localBash = createBashTool(localCwd);

  let sandbox: ContainerSandbox | undefined;

  async function ensureSandbox(): Promise<ContainerSandbox> {
    if (!sandbox) {
      const settings = pi.getSettings() as unknown as Record<string, unknown>;
      sandbox = new ContainerSandbox(
        resolveRuntime(process.env, settings),
        resolveImage(process.env, settings),
        localCwd,
      );
    }
    await sandbox.ensure();
    return sandbox;
  }

  pi.on("session_start", async (_event, ctx) => {
    ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("muted", "Container: starting…"));
    try {
      const active = await ensureSandbox();
      ctx.ui.setStatus(STATUS_KEY, containerStatusText(active.name));
      ctx.ui.notify(
        `Container ready (${active.runtime}). ${localCwd} is mounted at ${GUEST_WORKSPACE}.`,
        "info",
      );
    } catch (error) {
      ctx.ui.setStatus(STATUS_KEY, undefined);
      throw error;
    }
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    const active = sandbox;
    sandbox = undefined;
    if (!active) return;
    ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("muted", "Container: stopping"));
    try {
      await active.stop();
    } finally {
      ctx.ui.setStatus(STATUS_KEY, undefined);
    }
  });

  pi.registerTool({
    ...localBash,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createBashTool(GUEST_WORKSPACE, {
        operations: createContainerBashOps(active, localCwd),
      });
      return tool.execute(id, params, signal, onUpdate);
    },
  });

  pi.on("user_bash", async () => {
    const active = await ensureSandbox();
    return { operations: createContainerBashOps(active, localCwd) };
  });

  pi.on("before_agent_start", async (event) => {
    await ensureSandbox();
    return { systemPrompt: rewriteSystemPromptForContainer(event.systemPrompt, localCwd) };
  });

  pi.registerCommand("container", {
    description: "Show container sandbox status",
    handler: async (_args, ctx) => {
      const active = await ensureSandbox();
      ctx.ui.notify(
        [
          `Runtime: ${active.runtime}`,
          `Container: ${active.name}`,
          `Image: ${active.image}`,
          `Host workspace: ${localCwd}`,
          `Guest workspace: ${GUEST_WORKSPACE}`,
          `Shell: ${active.shellPath}`,
        ].join("\n"),
        "info",
      );
    },
  });
}
