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
 * workspace's node_modules is shared with the host by default; opt in to a
 * private per-workspace shadow directory under the pi agent dir with
 * "nodeModules": true in container.json, keeping the host's and the
 * container's pnpm installs (and their platform-specific native binaries)
 * apart. The pi package itself is mounted read-only at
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

import path from "node:path";
import { mkdirSync } from "node:fs";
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
  nodeModulesShadowHostPath,
  resolveImage,
  resolveMounts,
  resolveNodeModulesShadow,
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
import { GUEST_PACKAGE, GUEST_WORKSPACE, toolPathToGuest } from "./src/paths.ts";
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
  // Mounted files have a host and a guest spelling; the container tools only
  // see the guest one. Tool `path` arguments spelled as host paths are
  // rewritten here, at the single boundary where model-supplied arguments
  // reach the container-backed tools.
  const toGuestParams = <T extends { path?: string }>(params: T): T =>
    params.path === undefined
      ? params
      : { ...params, path: toolPathToGuest(localCwd, params.path) };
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
  let fileConfig: ContainerFileConfig = {};
  const skillMounts = emptySkillMountState();

  async function ensureSandbox(): Promise<ContainerSandbox> {
    if (!sandbox) {
      const mounts = [...resolveMounts(process.env, fileConfig), ...skillVolumeArgs(skillMounts)];
      if (resolveNodeModulesShadow(process.env, fileConfig)) {
        // Created before boot: runtimes would otherwise create a missing host
        // path as root, and pnpm must be able to write into it from the guest.
        nodeModulesShadowHost = nodeModulesShadowHostPath(localCwd, getAgentDir());
        mkdirSync(nodeModulesShadowHost, { recursive: true });
        const guestNodeModules = path.posix.join(GUEST_WORKSPACE, "node_modules");
        mounts.unshift(`${nodeModulesShadowHost}:${guestNodeModules}`);
      }
      activeMounts = mounts;
      sandbox = new ContainerSandbox(
        resolveRuntime(process.env, fileConfig),
        resolveImage(process.env, fileConfig),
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

  pi.registerTool({
    ...localRead,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createReadTool(GUEST_WORKSPACE, {
        operations: createContainerReadOps(active),
      });
      return tool.execute(id, toGuestParams(params), signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localWrite,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createWriteTool(GUEST_WORKSPACE, {
        operations: createContainerWriteOps(active),
      });
      return tool.execute(id, toGuestParams(params), signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localEdit,
    async execute(id, params, signal, onUpdate) {
      const active = await ensureSandbox();
      const tool = createEditTool(GUEST_WORKSPACE, {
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
      const tool = createLsTool(GUEST_WORKSPACE, {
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
      const tool = createFindTool(GUEST_WORKSPACE, {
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
