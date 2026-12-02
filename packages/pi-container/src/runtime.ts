import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { DEFAULT_RUNTIME } from "./env.ts";
import type { ContainerFileConfig } from "./config.ts";

/**
 * Emitted as "container:sandbox" when the container boundary starts (payload
 * active: true, with the guest mounts and the container name) and when it
 * stops (active: false), so other extensions — e.g. pi-permission-auto-review
 * and pi-lsp — can judge a tool call's blast radius against where it actually
 * runs, or run their own processes inside the sandbox.
 */
export const CONTAINER_SANDBOX_EVENT = "container:sandbox";

/** One bind mount as the container sees it. */
export interface ContainerMountInfo {
  /** Guest path inside the container. */
  guest: string;
  /** True when the mount is read-only and writes do not reach the host. */
  readOnly: boolean;
}

/** The payload of the "container:sandbox" event. */
export interface ContainerSandboxEvent {
  active: boolean;
  runtime?: ContainerRuntime;
  /** Container name, present when active — lets other extensions exec into the running sandbox. */
  name?: string;
  /** Path the host working directory is bind-mounted at (same absolute path in the container). */
  guestWorkspace?: string;
  /** All guest paths bind-mounted from the host, workspace included. */
  mounts?: ContainerMountInfo[];
}

/** Parse a runtime -v mount string ("host:guest[:opts]") into guest-side info. */
export function parseContainerMount(mount: string): ContainerMountInfo {
  const parts = mount.split(":");
  return {
    guest: parts[1] ?? mount,
    readOnly: (parts[2] ?? "").split(",").includes("ro"),
  };
}

// Nerd Font closed lock, green while the container boundary is active — same
// glyph the previous Gondolin VM indicator used.
const ICON_LOCK = "\uf023";
const GREEN = "\x1b[32m";
const RESET = "\x1b[39m";

export type ContainerRuntime = "container" | "docker";

/**
 * Runtime selector: the PI_CONTAINER_RUNTIME env var wins over the
 * "runtime" key in container.json (project over global); unknown values
 * fall back to the default.
 */
export function resolveRuntime(
  env: NodeJS.ProcessEnv,
  config: ContainerFileConfig,
): ContainerRuntime {
  const fromEnv = env.PI_CONTAINER_RUNTIME?.trim().toLowerCase();
  if (fromEnv === "container" || fromEnv === "docker") return fromEnv;
  const fromConfig = config.runtime?.trim().toLowerCase();
  if (fromConfig === "container" || fromConfig === "docker") return fromConfig;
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

export type CommandResult = {
  stdout: string;
  stderr: string;
  exitCode: number | null;
};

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

type ExecOptions = {
  /** Streams each stdout chunk, plus stderr as it drains. */
  onData?: (data: Buffer) => void;
  abortSignal?: AbortSignal;
};

/**
 * Long-lived container backing one pi session. The working directory is
 * bind-mounted rw at the same absolute path as on the host, the pi package
 * read-only at /pi/package, and the configured extra mounts plus the mounted
 * skill dirs on top; everything else in the container is ephemeral.
 */
export class ContainerSandbox {
  readonly name: string;
  readonly image: string;
  readonly localCwd: string;
  readonly runtime: ContainerRuntime;
  readonly extraVolume?: string;
  readonly mounts: string[];
  /** Guest paths mounted as tmpfs: memory-backed, gone when the container stops. */
  readonly tmpfsMounts: string[];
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
    extraVolume?: string,
    mounts: string[] = [],
    tmpfsMounts: string[] = [],
  ) {
    this.runtime = runtime;
    this.image = image;
    this.localCwd = localCwd;
    this.extraVolume = extraVolume;
    this.mounts = mounts;
    this.tmpfsMounts = tmpfsMounts;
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
      `${this.localCwd}:${this.localCwd}`,
      ...(this.extraVolume ? ["-v", this.extraVolume] : []),
      ...this.mounts.flatMap((mount) => ["-v", mount]),
      ...this.tmpfsMounts.flatMap((tmpfs) => ["--tmpfs", tmpfs]),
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

  /**
   * One-shot exec with captured output; a caller that wants output streamed
   * as it arrives also passes onData (which sees each stdout chunk, plus
   * stderr as it drains). Paths, patterns and file contents travel as argv
   * (never through a shell, never through stdin: exec stdin is not plumbed
   * without an interactive flag, so all data goes via arguments, chunked
   * where content is arbitrary).
   */
  async exec(args: string[], options: ExecOptions = {}): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.profile.binary, args, {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      const onAbort = () => {
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
      };
      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutChunks.push(chunk);
        options.onData?.(chunk);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrChunks.push(chunk);
        options.onData?.(chunk);
      });
      if (options.abortSignal?.aborted) onAbort();
      else options.abortSignal?.addEventListener("abort", onAbort, { once: true });
      child.on("error", (error: NodeJS.ErrnoException) => {
        options.abortSignal?.removeEventListener("abort", onAbort);
        reject(
          error.code === "ENOENT"
            ? new Error(this.profile.missingBinaryMessage)
            : new Error(`failed to launch ${this.profile.binary}: ${error.message}`),
        );
      });
      child.on("close", (code, signalName) => {
        options.abortSignal?.removeEventListener("abort", onAbort);
        resolve({
          exitCode: code ?? (signalName ? 143 : 1),
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
        });
      });
    });
  }

  /**
   * exec() plus the stale-container retry: if the failure looks like a
   * container or runtime service that went away, boot a fresh container and
   * run the same command once more.
   */
  async execWithRestart(args: string[], options: ExecOptions = {}): Promise<CommandResult> {
    const first = await this.exec(args, options);
    if (first.exitCode !== 0 && isStaleContainerError(this.runtime, first.stderr)) {
      await this.restart();
      return this.exec(args, options);
    }
    return first;
  }
}
