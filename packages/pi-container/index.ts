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
 * The host working directory is bind-mounted rw at the same absolute path
 * inside the container, so file changes write through to the host and the
 * same path spelling works in every tool. JS projects get a tmpfs shadow at
 * <cwd>/node_modules, keeping the host's and the container's pnpm installs
 * (and their platform-specific native binaries) apart; "nodeModules": false
 * in container.json shares one install with the host instead. The pi
 * package itself is mounted read-only at /pi/package
 * and the system prompt's documentation paths are rewritten to it. The host
 * temp directory (os.tmpdir()) is mounted read-only at the same path, so pi's
 * full-output files for truncated tool output are readable inside the
 * container.
 * Loaded skills are made available the same way: their host directories are
 * mounted read-only under /pi/skills/<name> (symlinked skill directories are
 * resolved on the host before mounting, so advertised paths keep working) and
 * the prompt's skill locations are rewritten to those guest paths. The prompt
 * also states the path scope: built-in tools run in the container, MCP tools
 * and other extensions' tools run on the host, and project paths are
 * identical in both places since the working directory is mounted at the same
 * path. Only /pi/package and /pi/skills paths need translation.
 * The container uses its default network — no TLS interception, no injected
 * certificate authorities. Only `PI_*`, `AI_AGENT` and the names listed in
 * `env` reach commands; proxy variables and all other host env stay outside.
 *
 * Runtimes (default: Apple container, docker as fallback):
 *   - Apple container: macOS 26+ on Apple silicon, `container system start`
 *   - Docker: any running Docker daemon (Docker Desktop, colima, OrbStack, …)
 */

import path from "node:path";
import { homedir } from "node:os";
import {
  createBashTool,
  createEditTool,
  createFindTool,
  createGrepToolDefinition,
  createLsTool,
  createReadTool,
  createWriteTool,
  getAgentDir,
  getPackageDir,
} from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadContainerConfig, type ContainerFileConfig } from "./src/config.ts";
import {
  resolveForwardedEnv,
  resolveImage,
  resolveMounts,
  resolveNodeModulesShadow,
  tmpDirMount,
} from "./src/env.ts";
import {
  createContainerBashOps,
  createContainerEditOps,
  createContainerFindOps,
  createContainerLsOps,
  createContainerReadOps,
  createContainerWriteOps,
  runContainerGrep,
} from "./src/ops.ts";
import { GUEST_PACKAGE, toPosix, toolPathToGuest } from "./src/paths.ts";
import { rewriteSystemPromptForContainer } from "./src/prompt.ts";
import {
  ContainerSandbox,
  CONTAINER_SANDBOX_EVENT,
  containerStatusText,
  resolveRuntime,
  parseContainerMount,
} from "./src/runtime.ts";
import type { ContainerSandboxEvent } from "./src/runtime.ts";
import {
  emptySkillMountState,
  mergeSkillMounts,
  scanSkillDirs,
  skillVolumeArgs,
} from "./src/skills.ts";

const STATUS_KEY = "container";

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
  // Normalize tool path arguments at the boundary where model-supplied
  // arguments reach the container-backed tools: strip @ prefixes and convert
  // absolute workspace paths to POSIX spelling; everything else passes through.
  const toGuestParams = <T extends { path?: string }>(params: T): T =>
    params.path === undefined
      ? params
      : { ...params, path: toolPathToGuest(localCwd, params.path) };
  const localBash = createBashTool(localCwd);
  const localRead = createReadTool(localCwd);
  const localWrite = createWriteTool(localCwd);
  const localEdit = createEditTool(localCwd);
  const localLs = createLsTool(localCwd);
  const localFind = createFindTool(localCwd);
  const localGrep = createGrepToolDefinition(localCwd);

  let sandbox: ContainerSandbox | undefined;
  let activeMounts: string[] = [];
  let forwardedEnv: string[] = [];
  let nodeModulesTmpfs = false;
  let fileConfig: ContainerFileConfig = {};
  const skillMounts = emptySkillMountState();

  async function ensureSandbox(): Promise<ContainerSandbox> {
    if (!sandbox) {
      const tmpMount = tmpDirMount();
      const mounts = [
        ...(tmpMount ? [tmpMount] : []),
        ...resolveMounts(process.env, fileConfig),
        ...skillVolumeArgs(skillMounts),
      ];
      forwardedEnv = resolveForwardedEnv(process.env, fileConfig);
      // The workspace bind mount is rw, so node_modules would write through to
      // the host. Shadowing mounts a tmpfs there instead: the container gets
      // its own install without touching the host, at the cost of being
      // memory-backed and lost when the container stops.
      nodeModulesTmpfs = resolveNodeModulesShadow(process.env, fileConfig, localCwd);
      const tmpfs = nodeModulesTmpfs ? [path.posix.join(toPosix(localCwd), "node_modules")] : [];
      activeMounts = mounts;
      sandbox = new ContainerSandbox(
        resolveRuntime(process.env, fileConfig),
        resolveImage(process.env, fileConfig),
        localCwd,
        undefined,
        packageVolume(),
        mounts,
        tmpfs,
      );
    }
    await sandbox.ensure();
    return sandbox;
  }

  pi.on("session_start", async (_event, ctx) => {
    ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("muted", "Container: starting…"));
    try {
      fileConfig = loadContainerConfig(ctx.cwd, ctx.isProjectTrusted());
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
        `Container ready (${active.runtime}). ${localCwd} is mounted at the same path.`,
        "info",
      );
      pi.events.emit(CONTAINER_SANDBOX_EVENT, {
        active: true,
        runtime: active.runtime,
        name: active.name,
        guestWorkspace: toPosix(localCwd),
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
      const tool = createBashTool(toPosix(localCwd), {
        operations: createContainerBashOps(active, localCwd, forwardedEnv),
      });
      return tool.execute(id, params, signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localRead,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createReadTool(toPosix(localCwd), {
        operations: createContainerReadOps(active),
      });
      return tool.execute(id, toGuestParams(params), signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localWrite,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createWriteTool(toPosix(localCwd), {
        operations: createContainerWriteOps(active),
      });
      return tool.execute(id, toGuestParams(params), signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localEdit,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createEditTool(toPosix(localCwd), {
        operations: createContainerEditOps(active),
      });
      return tool.execute(id, toGuestParams(params), signal, onUpdate);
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
      const tool = createLsTool(toPosix(localCwd), {
        operations: createContainerLsOps(active),
      });
      return tool.execute(id, toGuestParams(params), signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localFind,
    defaultActive: false,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createFindTool(toPosix(localCwd), {
        operations: createContainerFindOps(active),
      });
      return tool.execute(id, toGuestParams(params), signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localGrep,
    defaultActive: false,
    async execute(id, params, signal) {
      const active = await ensureSandbox();
      const result = await runContainerGrep(active, toGuestParams(params), signal);
      return { content: result.content, details: result.details } as Awaited<
        ReturnType<typeof localGrep.execute>
      >;
    },
  });

  pi.on("user_bash", async () => {
    const active = await ensureSandbox();
    return { operations: createContainerBashOps(active, localCwd, forwardedEnv) };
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
    const existing = sandbox;
    if (grew && existing) {
      const stale = existing;
      sandbox = undefined;
      await stale.stop();
    }
    const active = await ensureSandbox();
    // A fresh boot hands out a new container name; re-announce it so event
    // consumers exec into the live sandbox instead of a deleted container.
    if (active !== existing) {
      pi.events.emit(CONTAINER_SANDBOX_EVENT, {
        active: true,
        runtime: active.runtime,
        name: active.name,
        guestWorkspace: toPosix(localCwd),
        mounts: activeMounts.map(parseContainerMount),
      } satisfies ContainerSandboxEvent);
    }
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
          `Workspace: ${localCwd} (mounted at the same path in the container)`,
          `Package mount: ${active.extraVolume ? GUEST_PACKAGE : "unavailable"}`,
          `Node modules: ${nodeModulesTmpfs ? "tmpfs (ephemeral, per-container)" : "shared with the host"}`,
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
