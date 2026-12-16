import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { Machine } from "smolmachines";
import type { ExecOptions, MachineConfig, MountSpec, PortSpec, ResourceSpec } from "smolmachines";
import { toPosix } from "./paths.ts";

/**
 * Emitted as "container:sandbox" when the sandbox boundary starts (payload
 * active: true, with the guest mounts and the sandbox name) and when it stops
 * (active: false), so other extensions — e.g. pi-permission-auto-review and
 * pi-lsp — can judge a tool call's blast radius against where it actually
 * runs, or run their own processes inside the sandbox.
 */
export const CONTAINER_SANDBOX_EVENT = "container:sandbox";

/** One bind mount as the sandbox sees it. */
export interface ContainerMountInfo {
  /** Host path the mount reads from. */
  host: string;
  /** Guest path inside the machine. */
  guest: string;
  /** True when the mount is read-only and writes do not reach the host. */
  readOnly: boolean;
}

/** The payload of the "container:sandbox" event. */
export interface ContainerSandboxEvent {
  active: boolean;
  runtime?: ContainerRuntime;
  /** Sandbox name, present when active. */
  name?: string;
  /** Path the host working directory is mounted at (same absolute path in the machine). */
  guestWorkspace?: string;
  /** All guest paths mounted from the host, workspace included. */
  mounts?: ContainerMountInfo[];
}

/** Parse a mount string ("host:guest[:opts]") into its parts. */
export function parseContainerMount(mount: string): ContainerMountInfo {
  const parts = mount.split(":");
  return {
    host: parts[0] ?? mount,
    guest: parts[1] ?? mount,
    readOnly: (parts[2] ?? "").split(",").includes("ro"),
  };
}

// Nerd Font closed lock, green while the sandbox boundary is active — same
// glyph the previous VM indicator used.
const ICON_LOCK = "\uf023";
const GREEN = "\x1b[32m";
const RESET = "\x1b[39m";

export type ContainerRuntime = "smolvm";

/** The slice of the smolmachines Machine the sandbox drives. */
export type MachineLike = Pick<
  Machine,
  "name" | "exec" | "execStream" | "readFile" | "writeFile" | "delete"
>;

/** Fully resolved sandbox settings, ready to boot a machine. */
export interface SandboxSpec {
  image: string;
  localCwd: string;
  /** Extra mounts in host:guest[:opts] syntax; the workspace mount is added at boot. */
  mounts: string[];
  /** Read-only /pi/package mount, when the package dir is known (status display). */
  extraVolume?: string;
  /** Resource and egress settings; outbound network defaults to on. */
  resources?: ResourceSpec;
  /** Guest env merged under every exec's env. */
  guestEnv: Record<string, string>;
  /** Run every exec as this user (a passwd name or uid[:gid]). */
  user?: string;
  /** Host-to-guest TCP port forwards. */
  ports: PortSpec[];
  /** Commands run once as root on the machine's first start. */
  init: string[];
  /** Host dirs wiped when the sandbox restarts and deleted when it stops (node_modules shadow). */
  ephemeralDirs: string[];
}

/** SmolError codes meaning the machine or its transport went away mid-call. */
const STALE_MACHINE_CODES = new Set([
  "INTERRUPTED",
  "MACHINE_INTERRUPTED",
  "CONNECTION",
  "INVALID_STATE",
  "CONFLICT",
]);

/** Whether an exec failure looks like a machine/runtime that went away. */
export function isStaleMachineError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && STALE_MACHINE_CODES.has(code);
}

/** Footer status while the sandbox runs: green lock plus the machine name. */
export function containerStatusText(containerName: string): string {
  return `${GREEN}${ICON_LOCK} ${containerName}${RESET}`;
}

export type CommandResult = {
  stdout: string;
  stderr: string;
  exitCode: number | null;
};

export type SandboxExecOptions = {
  /** Working directory inside the machine. */
  cwd?: string;
  /** Env layered over the spec's guest env; only forwarded names reach it. */
  env?: Record<string, string>;
  /** Streams each stdout chunk, plus stderr as it drains. */
  onData?: (data: Buffer) => void;
  abortSignal?: AbortSignal;
};

function toMountSpec(mount: string): MountSpec {
  const { host, guest, readOnly } = parseContainerMount(mount);
  return { source: host, target: guest, readOnly };
}

/**
 * Long-lived microVM backing one pi session, run through the smolmachines
 * SDK's embedded engine (no daemon, no CLI). The working directory is mounted
 * rw at the same absolute path as on the host, the pi package read-only at
 * /pi/package, and the configured extra mounts plus the mounted skill dirs on
 * top; everything else in the machine is ephemeral. The engine reaps the VM
 * when this process dies however it dies, so a hard-killed pi leaves nothing
 * running.
 */
export class ContainerSandbox {
  readonly name: string;
  readonly image: string;
  readonly localCwd: string;
  readonly runtime: ContainerRuntime = "smolvm";
  readonly extraVolume?: string;
  readonly spec: SandboxSpec;
  shellPath = "/bin/sh";
  private machine?: MachineLike;
  private started = false;
  private starting?: Promise<void>;
  private readonly createFn: () => Promise<MachineLike>;

  constructor(spec: SandboxSpec, createFn?: () => Promise<MachineLike>) {
    this.spec = spec;
    this.image = spec.image;
    this.localCwd = spec.localCwd;
    this.extraVolume = spec.extraVolume;
    this.name = `pi-container-${randomUUID().slice(0, 8)}`;
    this.createFn =
      createFn ??
      (async () => {
        const availability = Machine.localAvailability();
        if (!availability.available) {
          throw new Error(
            `smolvm cannot run on this host (${availability.code}): ${availability.reason}`,
          );
        }
        const config: MachineConfig = {
          name: this.name,
          image: this.spec.image,
          // The workspace first so a mount nested inside it (the node_modules
          // shadow) layers on top deterministically.
          mounts: [
            toMountSpec(`${toPosix(this.spec.localCwd)}:${toPosix(this.spec.localCwd)}`),
            ...this.spec.mounts.map(toMountSpec),
          ],
          resources: { network: true, ...this.spec.resources },
          ports: this.spec.ports.length > 0 ? this.spec.ports : undefined,
        };
        // pi owns shutdown; the default would stop machines and re-raise on
        // SIGINT/SIGTERM, running its handlers twice. The engine still reaps
        // the VM when this process dies without stopping it.
        return Machine.create(config, { target: "local", handleSignals: false });
      });
  }

  /** Boots the machine once; later calls return immediately until restart(). */
  async ensure(): Promise<void> {
    if (this.started) return;
    this.starting ??= (async () => {
      await this.boot();
      this.started = true;
    })().finally(() => {
      this.starting = undefined;
    });
    await this.starting;
  }

  /** Discards the current machine and boots a fresh one. */
  async restart(): Promise<void> {
    this.started = false;
    this.starting = undefined;
    const stale = this.machine;
    this.machine = undefined;
    if (stale) await stale.delete().catch(() => {});
    this.resetEphemeralDirs();
    await this.ensure();
  }

  async stop(): Promise<void> {
    this.started = false;
    this.starting = undefined;
    const machine = this.machine;
    this.machine = undefined;
    if (machine) await machine.delete().catch(() => {});
    for (const dir of this.spec.ephemeralDirs) rmSync(dir, { recursive: true, force: true });
  }

  private resetEphemeralDirs(): void {
    for (const dir of this.spec.ephemeralDirs) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
    }
  }

  private async boot(): Promise<void> {
    const machine = await this.createFn();
    // Smolfile init commands provision the image on first start, before
    // anything (the shell probe included) looks at the toolset.
    for (const command of this.spec.init) {
      const result = await machine.exec(["sh", "-lc", command]);
      if (result.exitCode !== 0) {
        throw new Error(
          `init command failed: ${command}\n${result.stderr.trim() || `exit ${result.exitCode}`}`,
        );
      }
    }
    const probe = await machine.exec(["sh", "-lc", 'printf "%s" "$(command -v bash || true)"']);
    if (probe.exitCode !== 0) {
      throw new Error(`failed to probe the machine shell: ${probe.stderr.trim()}`);
    }
    const bashPath = probe.stdout.trim();
    if (bashPath) this.shellPath = bashPath;
    this.machine = machine;
  }

  private async machineReady(): Promise<MachineLike> {
    await this.ensure();
    const machine = this.machine;
    if (!machine) throw new Error("the sandbox machine is not running");
    return machine;
  }

  /**
   * One-shot exec with captured output; a caller that wants output streamed
   * as it arrives also passes onData (which sees each stdout chunk, plus
   * stderr as it drains). Paths, patterns and file contents travel as argv,
   * never through a shell — commands that need one run sh -lc explicitly.
   * An aborted command resolves with exit code 143 (SIGTERM), the shell
   * convention, so callers can report the termination like the local bash
   * tool does.
   */
  async exec(argv: string[], options: SandboxExecOptions = {}): Promise<CommandResult> {
    const machine = await this.machineReady();
    const execOptions: ExecOptions = {};
    if (options.cwd) execOptions.workdir = options.cwd;
    const mergedEnv = { ...this.spec.guestEnv, ...options.env };
    if (Object.keys(mergedEnv).length > 0) execOptions.env = mergedEnv;
    if (this.spec.user) execOptions.user = this.spec.user;
    if (options.abortSignal) execOptions.signal = options.abortSignal;

    let stdout = "";
    let stderr = "";
    try {
      if (options.onData) {
        let exitCode: number | null = null;
        for await (const event of machine.execStream(argv, execOptions)) {
          if (event.kind === "stdout" || event.kind === "stderr") {
            const data = event.data ?? "";
            if (event.kind === "stdout") stdout += data;
            else stderr += data;
            options.onData(Buffer.from(data, "utf8"));
          } else if (event.kind === "exit") {
            exitCode = event.exitCode ?? 0;
          } else {
            throw new Error(event.message || "the command failed without a message");
          }
        }
        if (exitCode === null) {
          throw new Error("the command stream ended without an exit status");
        }
        return { exitCode, stdout, stderr };
      }
      const result = await machine.exec(argv, execOptions);
      return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
    } catch (error) {
      if (options.abortSignal?.aborted) return { exitCode: 143, stdout, stderr };
      throw error;
    }
  }

  /**
   * exec() plus the stale-machine retry: if the failure looks like a machine
   * or engine that went away, boot a fresh machine and run the same command
   * once more.
   */
  async execWithRestart(argv: string[], options: SandboxExecOptions = {}): Promise<CommandResult> {
    try {
      return await this.exec(argv, options);
    } catch (error) {
      if (!isStaleMachineError(error)) throw error;
      await this.restart();
      return this.exec(argv, options);
    }
  }

  /** Binary-safe read through the machine's file transfer. */
  async readFile(absolutePath: string): Promise<Buffer> {
    const machine = await this.machineReady();
    try {
      return await machine.readFile(absolutePath);
    } catch (error) {
      if (!isStaleMachineError(error)) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`unable to read ${absolutePath}: ${message}`);
      }
      await this.restart();
      return (await this.machineReady()).readFile(absolutePath);
    }
  }

  async writeFile(absolutePath: string, content: string): Promise<void> {
    const machine = await this.machineReady();
    try {
      await machine.writeFile(absolutePath, content);
    } catch (error) {
      if (!isStaleMachineError(error)) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`unable to write ${absolutePath}: ${message}`);
      }
      await this.restart();
      await (await this.machineReady()).writeFile(absolutePath, content);
    }
  }
}
