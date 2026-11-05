/**
 * Runs pi's bash tool and user `!` commands inside a container, instead of on
 * the host.
 *
 * All model-facing filesystem access goes through the container: bash plus the
 * read/write/edit/ls/find/grep tools execute there. ls, find, and grep are not
 * in pi's default tool selection, so they are registered with defaultActive:
 * false and only reach the model when the tool selection enables them; bash,
 * read, write, and edit stay always-on, matching pi's defaults.
 *
 * The host working directory is bind-mounted rw at /workspace and file
 * changes write through to the host, so /workspace is the only workspace view
 * the model ever sees — the same path spelling works in every tool. The
 * workspace's node_modules is shadowed by a private per-workspace directory
 * under the pi agent dir, keeping the host's and the container's pnpm
 * installs (and their platform-specific native binaries) apart; opt out with
 * containerNodeModules: false. The pi package itself is mounted read-only at
 * /pi/package and the system prompt's documentation paths are rewritten to it.
 * Loaded skills are made available the same way: their host directories are
 * mounted read-only under /pi/skills/<name> (symlinked skill directories are
 * resolved on the host before mounting, so advertised paths keep working) and
 * the prompt's skill locations are rewritten to those guest paths. The prompt
 * also states the path scope: container paths for the built-in tools, host
 * paths for MCP and other extensions' tools (they run outside the container),
 * and the /workspace <-> host cwd mapping between the two views.
 * The container uses its default network — no TLS interception, no injected
 * certificate authorities, no proxy environment variables.
 *
 * Runtimes (default: Apple container, docker as fallback):
 *   - Apple container: macOS 26+ on Apple silicon, `container system start`
 *   - Docker: any running Docker daemon (Docker Desktop, colima, OrbStack, …)
 */

import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { spawn } from "node:child_process";
import {
  getAgentDir,
  loadSkillsFromDir,
} from "@earendil-works/pi-coding-agent";
import type { Skill } from "@earendil-works/pi-coding-agent";
import type {
  BashOperations,
  EditOperations,
  FindOperations,
  GrepToolInput,
  LsOperations,
  ReadOperations,
  WriteOperations,
} from "@earendil-works/pi-coding-agent";
import {
  createBashTool,
  createEditTool,
  createFindTool,
  createGrepToolDefinition,
  createLsTool,
  createReadTool,
  createWriteTool,
  getPackageDir,
} from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const GUEST_WORKSPACE = "/workspace";
const GUEST_PACKAGE = "/pi/package";
const GUEST_SKILLS = "/pi/skills";
export const DEFAULT_IMAGE = "git.karolak.fr/nicolas/pi-packages:latest";
export const DEFAULT_RUNTIME = "container" as const;
const STATUS_KEY = "container";

/**
 * Emitted as "container:sandbox" when the container boundary starts (payload
 * active: true, with the guest mounts) and when it stops (active: false), so
 * other extensions — e.g. pi-permission-auto-review — can judge a tool call's
 * blast radius against where it actually runs.
 */
export const CONTAINER_SANDBOX_EVENT = "container:sandbox";

/** One bind mount as the container sees it. */
export interface ContainerMountInfo {
  /** Guest path inside the container, e.g. /workspace. */
  guest: string;
  /** True when the mount is read-only and writes do not reach the host. */
  readOnly: boolean;
}

/** The payload of the "container:sandbox" event. */
export interface ContainerSandboxEvent {
  active: boolean;
  runtime?: ContainerRuntime;
  /** Guest path the host working directory is bind-mounted at. */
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

function stripAtPrefix(value: string): string {
  return value.startsWith("@") ? value.slice(1) : value;
}

function toPosix(value: string): string {
  return value.split(path.sep).join(path.posix.sep);
}

export function isInsideHostPath(root: string, value: string): boolean {
  const relativePath = path.relative(root, value);
  return (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !path.isAbsolute(relativePath))
  );
}

export function hostPathToGuest(localCwd: string, hostPath: string): string {
  const relativePath = path.relative(localCwd, hostPath);
  if (!isInsideHostPath(localCwd, hostPath)) return toPosix(hostPath);
  return relativePath
    ? path.posix.join(GUEST_WORKSPACE, toPosix(relativePath))
    : GUEST_WORKSPACE;
}

export function toGuestPath(localCwd: string, inputPath: string): string {
  const trimmed = stripAtPrefix(inputPath.trim());
  if (!trimmed) return GUEST_WORKSPACE;
  if (path.isAbsolute(trimmed)) {
    if (isInsideHostPath(localCwd, trimmed))
      return hostPathToGuest(localCwd, trimmed);
    return path.posix.resolve("/", toPosix(trimmed));
  }
  return path.posix.resolve(GUEST_WORKSPACE, toPosix(trimmed));
}

/**
 * Glob matcher for tool inputs (`find`'s pattern, `grep`'s glob filter),
 * matching container paths relative to the search root. `**` spans zero or
 * more directory segments, `*` and `?` stay within one segment, `[...]`
 * classes are supported; brace expansion is not (matching fd/ripgrep's
 * common subset without pulling in a dependency).
 */
export function globToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        while (pattern[i + 1] === "*") i++;
        if (pattern[i + 1] === "/") {
          i++;
          out += "(?:[^/]*/)*";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else if (char === "?") {
      out += "[^/]";
    } else if (char === "[") {
      const end = pattern.indexOf("]", i + 1);
      if (end === -1) {
        out += "\\[";
        continue;
      }
      let cls = pattern.slice(i + 1, end);
      i = end;
      if (cls.startsWith("!")) cls = `^${cls.slice(1)}`;
      out += `[${cls}]`;
    } else {
      out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^(?:${out})$`);
}

/**
 * Apply one glob to a relative path. Mirrors fd/ripgrep (gitignore-style)
 * semantics: a pattern also matches at any depth ("*.ts" matches
 * "src/x.ts"), a pattern whose glob has no slash matches any single path
 * segment ("*generated*" matches the "generated" directory and, by
 * extension, everything under it), and a "!" prefix inverts the match.
 */
export function matchesToolGlob(
  pattern: string,
  relativePath: string,
): boolean {
  const negated = pattern.startsWith("!");
  const body = negated ? pattern.slice(1) : pattern;
  const re = globToRegExp(body);
  const anyDepth = relativePath.includes("/")
    ? globToRegExp(`**/${body}`)
    : null;
  const matched =
    re.test(relativePath) ||
    (anyDepth !== null && anyDepth.test(relativePath)) ||
    relativePath
      .split("/")
      .some((segment) => segment.length > 0 && re.test(segment));
  return negated ? !matched : matched;
}

/**
 * Parse one line of `grep -HnI [-C]` output: `path:line:text` for matches,
 * `path-line-text` for context lines. The separator character doubles as the
 * match/context marker. Ambiguities (paths or content containing
 * `:<digits>:`) resolve to the first separator, which favors real paths.
 */
export function parseGrepOutputLine(
  line: string,
): {
  filePath: string;
  lineNumber: number;
  text: string;
  isContext: boolean;
} | null {
  const match = /^(.*?)([:-])(\d+)\2(.*)$/.exec(line);
  if (!match) return null;
  return {
    filePath: match[1],
    lineNumber: Number(match[3]),
    text: match[4],
    isContext: match[2] === "-",
  };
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
  return Object.entries(sanitized).flatMap(([key, value]) => [
    "-e",
    `${key}=${value}`,
  ]);
}

/**
 * Container image selector: the PI_CONTAINER_IMAGE env var wins over the
 * "containerImage" setting in settings.json; otherwise the default applies.
 */
export function resolveImage(
  env: NodeJS.ProcessEnv,
  settings: Record<string, unknown>,
): string {
  const fromEnv = env.PI_CONTAINER_IMAGE?.trim();
  if (fromEnv) return fromEnv;
  const fromSettings = settings.containerImage;
  return typeof fromSettings === "string" && fromSettings.trim()
    ? fromSettings.trim()
    : DEFAULT_IMAGE;
}

/**
 * Extra bind mounts in runtime `-v` syntax (host:guest[:opts]). The
 * PI_CONTAINER_MOUNTS env var (comma-separated) wins over the
 * "containerMounts" setting (string array); blank entries are dropped.
 */
export function resolveMounts(
  env: NodeJS.ProcessEnv,
  settings: Record<string, unknown>,
): string[] {
  const fromEnv = env.PI_CONTAINER_MOUNTS?.trim();
  const raw = fromEnv
    ? fromEnv.split(",")
    : Array.isArray(settings.containerMounts)
      ? settings.containerMounts
      : [];
  return raw
    .filter(
      (entry): entry is string => typeof entry === "string" && !!entry.trim(),
    )
    .map((entry) => entry.trim());
}

const OFF_VALUES = new Set(["false", "0", "off"]);

/**
 * Whether the container shadows the workspace's node_modules. On by default:
 * a single node_modules tree can only hold one platform's native binaries, so
 * host and container pnpm installs must never write the same tree — whichever
 * installed last would leave the other side with unusable binaries. Set the
 * "containerNodeModules" setting or PI_CONTAINER_NODE_MODULES to false/0/off
 * to share one install instead.
 */
export function resolveNodeModulesShadow(
  env: NodeJS.ProcessEnv,
  settings: Record<string, unknown>,
): boolean {
  const fromEnv = env.PI_CONTAINER_NODE_MODULES?.trim().toLowerCase();
  if (fromEnv) return !OFF_VALUES.has(fromEnv);
  const fromSettings = settings.containerNodeModules;
  if (typeof fromSettings === "boolean") return fromSettings;
  if (typeof fromSettings === "string" && fromSettings.trim()) {
    return !OFF_VALUES.has(fromSettings.trim().toLowerCase());
  }
  return true;
}

/**
 * Host directory backing the container's private node_modules, hashed per
 * workspace so each project keeps its own install and it survives container
 * restarts. Lives under the pi agent dir, outside the workspace mount, where
 * the host's pnpm never touches it.
 */
export function nodeModulesShadowHostPath(
  workspaceDir: string,
  agentDir: string,
): string {
  const workspaceReal = safeRealpath(workspaceDir) ?? workspaceDir;
  const hash = createHash("sha256")
    .update(workspaceReal)
    .digest("hex")
    .slice(0, 12);
  return path.join(agentDir, "container", hash, "node_modules");
}

/** Everything needed to mount one loaded skill. */
export type SkillMountInput = Pick<Skill, "name" | "filePath" | "baseDir">;

/**
 * Guest-side skill mount state for one container: which host directories
 * (resolved through symlinks) are mounted where under /pi/skills, and the
 * advertised SKILL.md path -> guest path rewrites for the system prompt.
 */
export interface SkillMountState {
  /** Mounted host directory (realpath) -> guest dir under /pi/skills. */
  mountedRoots: Map<string, string>;
  /** Advertised host SKILL.md path -> guest SKILL.md path. */
  guestFilePaths: Map<string, string>;
}

export function emptySkillMountState(): SkillMountState {
  return { mountedRoots: new Map(), guestFilePaths: new Map() };
}

function safeRealpath(value: string): string | undefined {
  try {
    return realpathSync(value);
  } catch {
    return undefined;
  }
}

/**
 * Guest mount name for a skill: the frontmatter name, lowercased to the Agent
 * Skills charset, falling back to the directory name. A collision with a
 * different directory gets a deterministic suffix from the real path.
 */
function skillMountName(
  name: string,
  rootDir: string,
  usedNames: Set<string>,
): string {
  const sanitize = (value: string): string =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const base = sanitize(name) || sanitize(path.basename(rootDir)) || "skill";
  if (!usedNames.has(base)) return base;
  const hash = createHash("sha256").update(rootDir).digest("hex").slice(0, 8);
  return `${base}-${hash}`;
}

/**
 * Grow the mount state from pi's loaded skills. A skill that resolves (after
 * chasing symlinks on the host) inside the workspace or the pi package is
 * already covered by those mounts — only a guest-path rewrite is recorded.
 * Anything else mounts its real directory read-only at /pi/skills/<name>,
 * deduplicated by real path. Returns whether new roots were added and the
 * container must be recreated to carry them.
 */
export function mergeSkillMounts(
  state: SkillMountState,
  skills: ReadonlyArray<SkillMountInput>,
  workspaceDir: string,
  packageDir?: string,
): boolean {
  const workspaceReal = safeRealpath(workspaceDir);
  const packageReal = packageDir ? safeRealpath(packageDir) : undefined;
  const usedNames = new Set<string>();
  for (const guestDir of state.mountedRoots.values()) {
    usedNames.add(path.posix.basename(guestDir));
  }
  let grew = false;
  for (const skill of skills) {
    const real = safeRealpath(skill.baseDir);
    if (!real) continue;
    if (workspaceReal && isInsideHostPath(workspaceReal, real)) {
      state.guestFilePaths.set(
        skill.filePath,
        path.posix.join(
          GUEST_WORKSPACE,
          toPosix(path.relative(workspaceReal, real)),
          "SKILL.md",
        ),
      );
      continue;
    }
    if (packageReal && isInsideHostPath(packageReal, real)) {
      state.guestFilePaths.set(
        skill.filePath,
        path.posix.join(
          GUEST_PACKAGE,
          toPosix(path.relative(packageReal, real)),
          "SKILL.md",
        ),
      );
      continue;
    }
    let guestDir = state.mountedRoots.get(real);
    if (!guestDir) {
      const name = skillMountName(skill.name, real, usedNames);
      guestDir = path.posix.join(GUEST_SKILLS, name);
      state.mountedRoots.set(real, guestDir);
      usedNames.add(name);
      grew = true;
    }
    state.guestFilePaths.set(
      skill.filePath,
      path.posix.join(guestDir, "SKILL.md"),
    );
  }
  return grew;
}

/** Runtime `-v` args for the mounted skill dirs: real host dir, read-only. */
export function skillVolumeArgs(state: SkillMountState): string[] {
  return [...state.mountedRoots].map(
    ([realDir, guestDir]) => `${realDir}:${guestDir}:ro`,
  );
}

/**
 * Skills under the given pi skill locations, loaded with pi's own discovery
 * rules. Used before the first prompt, when pi's authoritative skill list is
 * not yet available, so the eager boot already carries the common set.
 */
export function scanSkillDirs(dirs: ReadonlyArray<string>): SkillMountInput[] {
  const found: SkillMountInput[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const { skills } = loadSkillsFromDir({ dir, source: "pi-container" });
    found.push(
      ...skills.map(({ name, filePath, baseDir }) => ({
        name,
        filePath,
        baseDir,
      })),
    );
  }
  return found;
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
  if (fromSettings === "container" || fromSettings === "docker")
    return fromSettings;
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
    missingBinaryMessage:
      "docker binary not found — install Docker or start the Docker daemon",
    removeArgs: (name) => ["rm", "-f", name],
    isStaleError: (stderr) =>
      /No such container|is not running|Cannot connect to the Docker daemon/.test(
        stderr,
      ),
  },
};

/** Whether `stderr` from the runtime CLI reports a container/service that went away. */
export function isStaleContainerError(
  runtime: ContainerRuntime,
  stderr: string,
): boolean {
  return RUNTIME_PROFILES[runtime].isStaleError(stderr);
}

/** Footer status while the container runs: green lock plus the container name. */
export function containerStatusText(containerName: string): string {
  return `${GREEN}${ICON_LOCK} ${containerName}${RESET}`;
}

/**
 * The prompt block that states the container's path scope. Built-in tools are
 * re-registered against the container and only see its mounts, while MCP
 * servers and other extensions' tools run outside it and only see host paths —
 * the same file has two spellings, and passing the wrong one is the common
 * failure. The package mount line only applies when the package dir is known.
 */
export function containerPathGuidance(
  localCwd: string,
  packageDir?: string,
  skillsMount?: boolean,
): string {
  const packageScope = packageDir
    ? `, ${GUEST_PACKAGE} for pi's README, docs/, and examples/ (read-only)`
    : "";
  const skillsScope = skillsMount
    ? `, ${GUEST_SKILLS} for loaded skills (read-only)`
    : "";
  const packageMap = packageDir
    ? `; ${GUEST_PACKAGE}/<path> is ${packageDir}/<path>`
    : "";
  return [
    `Current working directory: ${GUEST_WORKSPACE}`,
    "",
    "Tools run in two places and see only their own filesystem — match the path spelling to where the tool runs:",
    `- Built-in tools (bash, read, write, edit, ls, find, grep) run inside the container: use container paths — ${GUEST_WORKSPACE} for the project (read-write)${packageScope}${skillsScope}.`,
    `- MCP tools and other extensions' tools run on the host: use host paths — ${localCwd} for the project; container paths like ${GUEST_WORKSPACE} do not exist for them.`,
    `- Translate when a path crosses the boundary: ${GUEST_WORKSPACE}/<path> is ${localCwd}/<path> on the host${packageMap}.`,
  ].join("\n");
}

/**
 * Rewrite the system prompt for the container view: advertised skill file
 * paths become their mounted guest paths, the pi package's documentation
 * paths (README, docs/, examples/) become /pi/package/..., and the cwd line
 * carries the path-scope guidance so container paths and host paths are used
 * with the tools that can see them.
 */
export function rewriteSystemPromptForContainer(
  systemPrompt: string,
  localCwd: string,
  packageDir?: string,
  skillGuestFilePaths?: ReadonlyMap<string, string>,
): string {
  let rewritten = systemPrompt;
  if (skillGuestFilePaths) {
    for (const [hostPath, guestPath] of skillGuestFilePaths) {
      rewritten = rewritten.split(hostPath).join(guestPath);
    }
  }
  if (packageDir) {
    const map: Record<string, string> = {
      [path.join(packageDir, "README.md")]: path.posix.join(
        GUEST_PACKAGE,
        "README.md",
      ),
      [path.join(packageDir, "docs")]: path.posix.join(GUEST_PACKAGE, "docs"),
      [path.join(packageDir, "examples")]: path.posix.join(
        GUEST_PACKAGE,
        "examples",
      ),
    };
    for (const [hostPath, guestPath] of Object.entries(map)) {
      rewritten = rewritten.split(hostPath).join(guestPath);
    }
  }
  const hostLine = `Current working directory: ${localCwd}`;
  const skillsMount =
    skillGuestFilePaths !== undefined &&
    [...skillGuestFilePaths.values()].some((guestPath) =>
      guestPath.startsWith(`${GUEST_SKILLS}/`),
    );
  const guidance = containerPathGuidance(localCwd, packageDir, skillsMount);
  return rewritten.includes(hostLine)
    ? rewritten.replace(hostLine, () => guidance)
    : `${rewritten}\n\n${guidance}`;
}

type CommandResult = {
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

type CaptureOptions = {
  abortSignal?: AbortSignal;
};

type ExecStreamOptions = {
  onData: (data: Buffer) => void;
  abortSignal: AbortSignal;
};

/**
 * Long-lived container backing one pi session. The workspace is bind-mounted
 * rw at /workspace, the pi package read-only at /pi/package, and the configured
 * extra mounts plus the mounted skill dirs on top; everything else in the
 * container is ephemeral.
 */
export class ContainerSandbox {
  readonly name: string;
  readonly image: string;
  readonly localCwd: string;
  readonly runtime: ContainerRuntime;
  readonly extraVolume?: string;
  readonly mounts: string[];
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
  ) {
    this.runtime = runtime;
    this.image = image;
    this.localCwd = localCwd;
    this.extraVolume = extraVolume;
    this.mounts = mounts;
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
    await runCommand(
      this.profile.binary,
      this.profile.removeArgs(this.name),
    ).catch(() => {});
    await this.ensure();
  }

  async stop(): Promise<void> {
    this.started = false;
    await runCommand(
      this.profile.binary,
      this.profile.removeArgs(this.name),
    ).catch(() => {});
  }

  private async boot(): Promise<void> {
    const started = await runCommand(this.profile.binary, [
      "run",
      "-d",
      "--name",
      this.name,
      "-v",
      `${this.localCwd}:${GUEST_WORKSPACE}`,
      ...(this.extraVolume ? ["-v", this.extraVolume] : []),
      ...this.mounts.flatMap((mount) => ["-v", mount]),
      this.image,
      "tail",
      "-f",
      "/dev/null",
    ]);
    if (started.exitCode !== 0)
      throw new Error(started.stderr.trim() || "container run failed");
    const probe = await runCommand(this.profile.binary, [
      "exec",
      this.name,
      "/bin/sh",
      "-lc",
      'printf "%s|%s" "$(command -v bash || true)" "$HOME"',
    ]);
    if (probe.exitCode !== 0) {
      throw new Error(
        `failed to probe container shell: ${probe.stderr.trim()}`,
      );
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
      const child = spawn(this.profile.binary, args, {
        stdio: ["ignore", "pipe", "pipe"],
      });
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
      else
        options.abortSignal.addEventListener("abort", onAbort, { once: true });
      child.on("error", (error: NodeJS.ErrnoException) => {
        options.abortSignal.removeEventListener("abort", onAbort);
        reject(
          error.code === "ENOENT"
            ? new Error(this.profile.missingBinaryMessage)
            : new Error(
                `failed to launch ${this.profile.binary}: ${error.message}`,
              ),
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

  /**
   * One-shot exec with fully captured output. Paths, patterns and file
   * contents travel as argv (never through a shell, never through stdin:
   * exec stdin is not plumbed without an interactive flag, so all data
   * goes via arguments, chunked where content is arbitrary).
   */
  async capture(
    args: string[],
    options: CaptureOptions = {},
  ): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.profile.binary, args, {
        stdio: ["ignore", "pipe", "pipe"],
      });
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
      const onAbort = () => {
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
      };
      if (options.abortSignal) {
        if (options.abortSignal.aborted) onAbort();
        else
          options.abortSignal.addEventListener("abort", onAbort, {
            once: true,
          });
      }
      child.on("error", (error: NodeJS.ErrnoException) => {
        options.abortSignal?.removeEventListener("abort", onAbort);
        reject(
          error.code === "ENOENT"
            ? new Error(this.profile.missingBinaryMessage)
            : new Error(
                `failed to launch ${this.profile.binary}: ${error.message}`,
              ),
        );
      });
      child.on("close", (code) => {
        options.abortSignal?.removeEventListener("abort", onAbort);
        resolve({ stdout, stderr, exitCode: code ?? 1 });
      });
    });
  }

  /**
   * capture() plus the stale-container retry: if the failure looks like a
   * container or runtime service that went away, boot a fresh container and
   * run the same command once more.
   */
  async captureWithRestart(
    args: string[],
    options: CaptureOptions = {},
  ): Promise<CommandResult> {
    const first = await this.capture(args, options);
    if (
      first.exitCode !== 0 &&
      isStaleContainerError(this.runtime, first.stderr)
    ) {
      await this.restart();
      return this.capture(args, options);
    }
    return first;
  }
}

function requireSuccess(result: CommandResult, fallback: string): void {
  if (result.exitCode !== 0) {
    throw new Error(
      result.stderr.trim() || `${fallback} (exit ${result.exitCode ?? "null"})`,
    );
  }
}

/**
 * Binary-safe read through the container: base64 on the wire, decoded here.
 * base64 output includes line breaks; the decoder skips them.
 */
async function readFileFromContainer(
  sandbox: ContainerSandbox,
  absolutePath: string,
): Promise<Buffer> {
  const result = await sandbox.captureWithRestart([
    "exec",
    sandbox.name,
    "base64",
    absolutePath,
  ]);
  requireSuccess(result, `unable to read ${absolutePath}`);
  return Buffer.from(result.stdout, "base64");
}

function createContainerReadOps(sandbox: ContainerSandbox): ReadOperations {
  return {
    readFile: (absolutePath) => readFileFromContainer(sandbox, absolutePath),
    access: async (absolutePath) => {
      const result = await sandbox.captureWithRestart([
        "exec",
        sandbox.name,
        "test",
        "-r",
        absolutePath,
      ]);
      requireSuccess(result, `not readable: ${absolutePath}`);
    },
    detectImageMimeType: async (absolutePath) => {
      const ext = path.posix.extname(absolutePath).toLowerCase();
      return (
        {
          ".png": "image/png",
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".gif": "image/gif",
          ".webp": "image/webp",
        }[ext] ?? null
      );
    },
  };
}

/**
 * Write file contents through the container as chunked base64 argv: every
 * chunk is one exec appending to the file, so content size is unbounded and
 * each call stays far below every runtime's argv limit (chunks are kept
 * 4-character aligned so each decodes independently). A stale container
 * mid-write restarts and redoes the whole write from scratch.
 */
export function splitBase64Chunks(value: string, size: number): string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < value.length; offset += size) {
    chunks.push(value.slice(offset, offset + size));
  }
  return chunks.length > 0 ? chunks : [""];
}

const WRITE_CHUNK_CHARS = 24_000; // divisible by 4; ~18KB of content per exec

async function writeFileChunks(
  sandbox: ContainerSandbox,
  absolutePath: string,
  base64: string,
): Promise<void> {
  const chunks = splitBase64Chunks(base64, WRITE_CHUNK_CHARS);
  for (let index = 0; index < chunks.length; index++) {
    const redirect = index === 0 ? ">" : ">>";
    const result = await sandbox.capture([
      "exec",
      sandbox.name,
      "sh",
      "-c",
      `printf %s "$1" | base64 -d ${redirect} "$2"`,
      "sh",
      chunks[index],
      absolutePath,
    ]);
    requireSuccess(result, `unable to write ${absolutePath}`);
  }
}

async function writeFileThroughContainer(
  sandbox: ContainerSandbox,
  absolutePath: string,
  content: string,
): Promise<void> {
  const base64 = Buffer.from(content, "utf8").toString("base64");
  try {
    await writeFileChunks(sandbox, absolutePath, base64);
  } catch (error) {
    const stderr = error instanceof Error ? error.message : String(error);
    if (!isStaleContainerError(sandbox.runtime, stderr)) throw error;
    await sandbox.restart();
    await writeFileChunks(sandbox, absolutePath, base64);
  }
}

function createContainerWriteOps(sandbox: ContainerSandbox): WriteOperations {
  return {
    writeFile: (absolutePath, content) =>
      writeFileThroughContainer(sandbox, absolutePath, content),
    mkdir: async (dirPath) => {
      const result = await sandbox.captureWithRestart([
        "exec",
        sandbox.name,
        "mkdir",
        "-p",
        dirPath,
      ]);
      requireSuccess(result, `unable to create directory ${dirPath}`);
    },
  };
}

function createContainerEditOps(sandbox: ContainerSandbox): EditOperations {
  const read = createContainerReadOps(sandbox);
  const write = createContainerWriteOps(sandbox);
  return {
    readFile: read.readFile,
    writeFile: write.writeFile,
    access: async (absolutePath) => {
      const result = await sandbox.captureWithRestart([
        "exec",
        sandbox.name,
        "sh",
        "-c",
        'test -r "$1" && test -w "$1"',
        "sh",
        absolutePath,
      ]);
      requireSuccess(result, `not writable: ${absolutePath}`);
    },
  };
}

function createContainerLsOps(sandbox: ContainerSandbox): LsOperations {
  /** One exec for kind+existence: `d`irectory, `f`ile, or `n`o such entry. */
  const probe = async (absolutePath: string): Promise<"d" | "f" | "n"> => {
    const result = await sandbox.captureWithRestart([
      "exec",
      sandbox.name,
      "sh",
      "-c",
      'if [ -d "$1" ]; then printf d; elif [ -e "$1" ]; then printf f; else printf n; fi',
      "sh",
      absolutePath,
    ]);
    requireSuccess(result, `unable to stat ${absolutePath}`);
    const kind = result.stdout.trim();
    if (kind === "d" || kind === "f") return kind;
    throw new Error(`no such file or directory: ${absolutePath}`);
  };
  return {
    exists: async (absolutePath) => {
      const result = await sandbox.captureWithRestart([
        "exec",
        sandbox.name,
        "test",
        "-e",
        absolutePath,
      ]);
      return result.exitCode === 0;
    },
    stat: async (absolutePath) => {
      const kind = await probe(absolutePath);
      return { isDirectory: () => kind === "d" };
    },
    readdir: async (absolutePath) => {
      const result = await sandbox.captureWithRestart([
        "exec",
        sandbox.name,
        "ls",
        "-1A",
        absolutePath,
      ]);
      requireSuccess(result, `unable to list ${absolutePath}`);
      return result.stdout.split("\n").filter((entry) => entry.length > 0);
    },
  };
}

/**
 * Find operations backed by the container's `find` plus in-process glob
 * matching. NOTE: node_modules/.git are pruned at the find level for
 * performance, mirroring pi's default ignore list (which filters them from
 * results anyway); a model explicitly globbing into them gets no results.
 */
function createContainerFindOps(sandbox: ContainerSandbox): FindOperations {
  return {
    exists: async (absolutePath) => {
      const result = await sandbox.captureWithRestart([
        "exec",
        sandbox.name,
        "test",
        "-e",
        absolutePath,
      ]);
      return result.exitCode === 0;
    },
    glob: async (pattern, cwd, { ignore, limit }) => {
      const root = path.posix.resolve(cwd);
      const found = await sandbox.captureWithRestart([
        "exec",
        sandbox.name,
        "find",
        root,
        "(",
        "-name",
        "node_modules",
        "-o",
        "-name",
        ".git",
        ")",
        "-prune",
        "-o",
        "-type",
        "f",
        "-print",
      ]);
      requireSuccess(found, `unable to search ${root}`);
      const patternRe = globToRegExp(pattern);
      const anyDepthRe = relativePathIncludesSlash(pattern)
        ? globToRegExp(`**/${pattern}`)
        : null;
      const ignoreRes = ignore.map((entry) => globToRegExp(entry));
      const results: string[] = [];
      for (const entry of found.stdout.split("\n")) {
        if (!entry) continue;
        const relative = path.posix.relative(root, entry);
        if (!relative || relative.startsWith("..")) continue;
        if (ignoreRes.some((re) => re.test(relative))) continue;
        if (
          !patternRe.test(relative) &&
          !(anyDepthRe && anyDepthRe.test(relative))
        )
          continue;
        results.push(entry);
        if (results.length >= limit) break;
      }
      return results;
    },
  };
}

function relativePathIncludesSlash(pattern: string): boolean {
  return pattern.includes("/");
}

/**
 * Container-backed grep. pi's grep tool delegates only isDirectory/readFile
 * to operations and always spawns host ripgrep for the search itself, which
 * cannot see the container filesystem — so this reimplements its output
 * contract on top of busybox grep (matches with -n, context via -C, binary
 * files skipped with -I).
 */
async function runContainerGrep(
  sandbox: ContainerSandbox,
  params: GrepToolInput,
  signal?: AbortSignal,
): Promise<{
  content: Array<{ type: "text"; text: string }>;
  details?: { matchLimitReached?: number; linesTruncated?: boolean };
}> {
  if (signal?.aborted) throw new Error("Operation aborted");
  await sandbox.ensure();

  const search = toGuestPath(GUEST_WORKSPACE, params.path ?? ".");
  const probe = await sandbox.captureWithRestart([
    "exec",
    sandbox.name,
    "test",
    "-e",
    search,
  ]);
  if (probe.exitCode !== 0) throw new Error(`Path not found: ${search}`);
  const dirProbe = await sandbox.captureWithRestart([
    "exec",
    sandbox.name,
    "test",
    "-d",
    search,
  ]);
  const searchIsDir = dirProbe.exitCode === 0;

  const flags = `-HnI${params.ignoreCase ? "i" : ""}${params.literal ? "F" : ""}`;
  const contextValue =
    params.context && params.context > 0 ? params.context : 0;
  const contextFlag = contextValue > 0 ? ` -C "$3"` : "";
  // The pattern reaches grep as a positional parameter, so regex or shell
  // metacharacters in it can never be misinterpreted (even leading dashes).
  const script = `find "$2" \\( -name node_modules -o -name .git \\) -prune -o -type f -print0 | xargs -0 grep ${flags}${contextFlag} -e "$1"`;
  const result = await sandbox.captureWithRestart([
    "exec",
    sandbox.name,
    "sh",
    "-c",
    script,
    "sh",
    params.pattern,
    search,
    String(contextValue),
  ]);

  type ParsedGrepLine = NonNullable<ReturnType<typeof parseGrepOutputLine>>;
  const matches: ParsedGrepLine[] = [];
  for (const line of result.stdout.split("\n")) {
    if (!line) continue;
    const parsed = parseGrepOutputLine(line);
    if (parsed && !parsed.isContext) matches.push(parsed);
  }
  if (matches.length === 0 && result.stderr.trim()) {
    throw new Error(result.stderr.trim());
  }

  const effectiveLimit = Math.max(1, params.limit ?? 100);
  const displayPath = (filePath: string): string => {
    if (searchIsDir) {
      const relative = path.posix.relative(search, filePath);
      if (relative && !relative.startsWith("..")) return relative;
    }
    return path.posix.basename(filePath);
  };
  const globFilter = params.glob
    ? (relative: string) => matchesToolGlob(params.glob as string, relative)
    : () => true;

  const outputLines: string[] = [];
  let linesTruncated = false;
  const fileCache = new Map<string, string[]>();
  const getFileLines = async (filePath: string): Promise<string[]> => {
    const cached = fileCache.get(filePath);
    if (cached) return cached;
    let lines: string[] = [];
    try {
      const content = await readFileFromContainer(sandbox, filePath);
      lines = content.toString("utf8").replace(/\r\n/g, "\n").split("\n");
    } catch {
      lines = [];
    }
    fileCache.set(filePath, lines);
    return lines;
  };
  const pushLine = (line: string, wasTruncated: boolean) => {
    if (wasTruncated) linesTruncated = true;
    outputLines.push(line);
  };

  const kept: Array<ParsedGrepLine & { relative: string }> = [];
  let matchLimitReached = false;
  for (const match of matches) {
    const relative = displayPath(match.filePath);
    if (!globFilter(relative)) continue;
    if (kept.length >= effectiveLimit) {
      matchLimitReached = true;
      break;
    }
    kept.push({ ...match, relative });
  }

  if (kept.length === 0)
    return { content: [{ type: "text", text: "No matches found" }] };

  for (const match of kept) {
    if (contextValue === 0) {
      const sanitized = match.text.replace(/\r/g, "");
      const { text, wasTruncated } = truncateGrepLine(sanitized);
      pushLine(`${match.relative}:${match.lineNumber}: ${text}`, wasTruncated);
      continue;
    }
    const lines = await getFileLines(match.filePath);
    if (lines.length === 0) {
      pushLine(
        `${match.relative}:${match.lineNumber}: (unable to read file)`,
        false,
      );
      continue;
    }
    const start = Math.max(1, match.lineNumber - contextValue);
    const end = Math.min(lines.length, match.lineNumber + contextValue);
    for (let current = start; current <= end; current++) {
      const { text, wasTruncated } = truncateGrepLine(
        (lines[current - 1] ?? "").replace(/\r/g, ""),
      );
      pushLine(
        current === match.lineNumber
          ? `${match.relative}:${current}: ${text}`
          : `${match.relative}-${current}- ${text}`,
        wasTruncated,
      );
    }
  }

  const rawOutput = outputLines.join("\n");
  const truncation = truncateGrepOutput(rawOutput, 50 * 1024);
  const notices: string[] = [];
  if (matchLimitReached) {
    notices.push(
      `${effectiveLimit} matches limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
    );
  }
  if (truncation.truncated) notices.push(`50.0KB limit reached`);
  if (linesTruncated) {
    notices.push(
      `Some lines truncated to 500 chars. Use read tool to see full lines`,
    );
  }
  let output = truncation.content;
  if (notices.length > 0) output += `\n\n[${notices.join(". ")}]`;
  return {
    content: [{ type: "text", text: output }],
    details:
      notices.length > 0
        ? {
            ...(matchLimitReached ? { matchLimitReached: effectiveLimit } : {}),
            ...(linesTruncated ? { linesTruncated: true } : {}),
          }
        : undefined,
  };
}

const GREP_MAX_LINE_LENGTH = 500;

function truncateGrepLine(line: string): {
  text: string;
  wasTruncated: boolean;
} {
  if (line.length <= GREP_MAX_LINE_LENGTH)
    return { text: line, wasTruncated: false };
  return {
    text: `${line.slice(0, GREP_MAX_LINE_LENGTH)}... [truncated]`,
    wasTruncated: true,
  };
}

/**
 * Byte-capped head truncation that never splits a line (mirrors pi's
 * truncateHead, which is not part of the package's public exports).
 */
function truncateGrepOutput(
  content: string,
  maxBytes: number,
): { content: string; truncated: boolean } {
  if (Buffer.byteLength(content, "utf8") <= maxBytes)
    return { content, truncated: false };
  const lines = content.split("\n");
  const kept: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    const lineBytes =
      Buffer.byteLength(line, "utf8") + (kept.length > 0 ? 1 : 0);
    if (bytes + lineBytes > maxBytes) break;
    bytes += lineBytes;
    kept.push(line);
  }
  return { content: kept.join("\n"), truncated: true };
}

function createContainerBashOps(
  sandbox: ContainerSandbox,
  localCwd: string,
): BashOperations {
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
        let result = await sandbox.execStream(args(), {
          onData,
          abortSignal: controller.signal,
        });
        if (
          result.exitCode !== 0 &&
          isStaleContainerError(sandbox.runtime, result.stderr)
        ) {
          await sandbox.restart();
          result = await sandbox.execStream(args(), {
            onData,
            abortSignal: controller.signal,
          });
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

/** Mount spec for the read-only /pi/package mount, when the package dir is known. */
function packageVolume(): string | undefined {
  try {
    const packageDir = getPackageDir();
    return packageDir ? `${packageDir}:${GUEST_PACKAGE}:ro` : undefined;
  } catch {
    return undefined;
  }
}

export default function (pi: ExtensionAPI) {
  const localCwd = process.cwd();
  let nodeModulesShadowHost: string | undefined;
  const localBash = createBashTool(localCwd);
  const localRead = createReadTool(localCwd);
  const localWrite = createWriteTool(localCwd);
  const localEdit = createEditTool(localCwd);
  const localLs = createLsTool(localCwd);
  const localFind = createFindTool(localCwd);
  const localGrep = createGrepToolDefinition(localCwd);

  let sandbox: ContainerSandbox | undefined;
  let activeMounts: string[] = [];
  const skillMounts = emptySkillMountState();

  async function ensureSandbox(): Promise<ContainerSandbox> {
    if (!sandbox) {
      const settings = pi.getSettings() as unknown as Record<string, unknown>;
      const mounts = [
        ...resolveMounts(process.env, settings),
        ...skillVolumeArgs(skillMounts),
      ];
      if (resolveNodeModulesShadow(process.env, settings)) {
        // Created before boot: runtimes would otherwise create a missing host
        // path as root, and pnpm must be able to write into it from the guest.
        nodeModulesShadowHost = nodeModulesShadowHostPath(
          localCwd,
          getAgentDir(),
        );
        mkdirSync(nodeModulesShadowHost, { recursive: true });
        const guestNodeModules = path.posix.join(
          GUEST_WORKSPACE,
          "node_modules",
        );
        mounts.unshift(`${nodeModulesShadowHost}:${guestNodeModules}`);
      }
      activeMounts = mounts;
      sandbox = new ContainerSandbox(
        resolveRuntime(process.env, settings),
        resolveImage(process.env, settings),
        localCwd,
        undefined,
        packageVolume(),
        mounts,
      );
    }
    await sandbox.ensure();
    return sandbox;
  }

  pi.on("session_start", async (_event, ctx) => {
    ctx.ui.setStatus(
      STATUS_KEY,
      ctx.ui.theme.fg("muted", "Container: starting…"),
    );
    try {
      // Seed the skill mounts from the default skill locations so the eager
      // boot already carries the common set; the first prompt's authoritative
      // skill list grows it when pi loaded skills from other locations too.
      mergeSkillMounts(
        skillMounts,
        scanSkillDirs([
          path.join(localCwd, ".pi", "skills"),
          path.join(localCwd, ".agents", "skills"),
          path.join(getAgentDir(), "skills"),
          path.join(homedir(), ".agents", "skills"),
        ]),
        localCwd,
        packageDirSafe(),
      );
      const active = await ensureSandbox();
      ctx.ui.setStatus(STATUS_KEY, containerStatusText(active.name));
      ctx.ui.notify(
        `Container ready (${active.runtime}). ${localCwd} is mounted at ${GUEST_WORKSPACE}.`,
        "info",
      );
      pi.events.emit(CONTAINER_SANDBOX_EVENT, {
        active: true,
        runtime: active.runtime,
        guestWorkspace: GUEST_WORKSPACE,
        mounts: activeMounts.map(parseContainerMount),
      } satisfies ContainerSandboxEvent);
    } catch (error) {
      ctx.ui.setStatus(STATUS_KEY, undefined);
      throw error;
    }
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    const active = sandbox;
    sandbox = undefined;
    pi.events.emit(CONTAINER_SANDBOX_EVENT, {
      active: false,
    } satisfies ContainerSandboxEvent);
    if (!active) return;
    ctx.ui.setStatus(
      STATUS_KEY,
      ctx.ui.theme.fg("muted", "Container: stopping"),
    );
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

  pi.registerTool({
    ...localRead,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createReadTool(GUEST_WORKSPACE, {
        operations: createContainerReadOps(active),
      });
      return tool.execute(id, params, signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localWrite,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createWriteTool(GUEST_WORKSPACE, {
        operations: createContainerWriteOps(active),
      });
      return tool.execute(id, params, signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localEdit,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createEditTool(GUEST_WORKSPACE, {
        operations: createContainerEditOps(active),
      });
      return tool.execute(id, params, signal, onUpdate);
    },
  });

  // ls, find, and grep sit outside pi's default tool selection, and a plain
  // registration would activate them in every session. defaultActive: false
  // leaves that choice to the selection (--tools, defaultTools, /tools);
  // when they run, their names still resolve to these container-backed tools.
  pi.registerTool({
    ...localLs,
    defaultActive: false,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createLsTool(GUEST_WORKSPACE, {
        operations: createContainerLsOps(active),
      });
      return tool.execute(id, params, signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localFind,
    defaultActive: false,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createFindTool(GUEST_WORKSPACE, {
        operations: createContainerFindOps(active),
      });
      return tool.execute(id, params, signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localGrep,
    defaultActive: false,
    async execute(id, params, signal) {
      const active = await ensureSandbox();
      const result = await runContainerGrep(active, params, signal);
      return { content: result.content, details: result.details } as Awaited<
        ReturnType<typeof localGrep.execute>
      >;
    },
  });

  pi.on("user_bash", async () => {
    const active = await ensureSandbox();
    return { operations: createContainerBashOps(active, localCwd) };
  });

  pi.on("before_agent_start", async (event) => {
    // pi's own skill list is authoritative here: it also covers skills loaded
    // from settings entries and packages, which the startup scan cannot see.
    // Recreating a freshly started container to add a mount is cheap.
    const grew = mergeSkillMounts(
      skillMounts,
      event.systemPromptOptions.skills,
      localCwd,
      packageDirSafe(),
    );
    if (grew && sandbox) {
      const stale = sandbox;
      sandbox = undefined;
      await stale.stop();
    }
    await ensureSandbox();
    return {
      systemPrompt: rewriteSystemPromptForContainer(
        event.systemPrompt,
        localCwd,
        packageDirSafe(),
        skillMounts.guestFilePaths,
      ),
    };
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
          `Package mount: ${active.extraVolume ? GUEST_PACKAGE : "unavailable"}`,
          `Node modules: ${nodeModulesShadowHost ?? "shared with the host"}`,
          `Shell: ${active.shellPath}`,
        ].join("\n"),
        "info",
      );
    },
  });
}

function packageDirSafe(): string | undefined {
  try {
    return getPackageDir() || undefined;
  } catch {
    return undefined;
  }
}
