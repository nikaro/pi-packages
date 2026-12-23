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
 * inside the machine, so file changes write through to the host and the
 * same path spelling works in every tool. The pi package itself is mounted
 * read-only at /pi/package
 * and the system prompt's documentation paths are rewritten to it. The host
 * temp directory (os.tmpdir()) is mounted read-only at the same path, so pi's
 * full-output files for truncated tool output are readable inside the
 * container.
 * Loaded skills are made available the same way: each skill's root directory
 * is mounted read-only under /pi/skills/<root-name> — one share per root, not
 * per skill, since the VMM caps virtiofs shares — with symlinked skill
 * directories resolved on the host before mounting, and the prompt's skill
 * locations are rewritten to those guest paths. The prompt
 * also states the path scope: built-in tools run in the container, MCP tools
 * and other extensions' tools run on the host, and project paths are
 * identical in both places since the working directory is mounted at the same
 * path. Only /pi/package and /pi/skills paths need translation.
 * The container uses its default network — no TLS interception, no injected
 * certificate authorities. Only `PI_*`, `AI_AGENT` and the names listed in
 * `env` reach commands; proxy variables and all other host env stay outside.
 *
 * The sandbox is a smolvm microVM, driven through the smolmachines SDK's
 * embedded engine — no runtime CLI, no daemon. The SDK bundles the engine and
 * guest rootfs; it runs on Apple silicon Macs and glibc Linux with /dev/kvm.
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
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadContainerConfig, warn, type ContainerFileConfig } from "./src/config.ts";
import {
  resolveForwardedEnv,
  resolveImageOverride,
  resolveMounts,
  resolveSmolfile,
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
  parseContainerMount,
} from "./src/runtime.ts";
import type { ContainerSandboxEvent, SandboxSpec } from "./src/runtime.ts";
import { DEFAULT_IMAGE, DEFAULT_SMOLFILE, loadSmolfile, parseSmolfile } from "./src/smolfile.ts";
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

/**
 * Fail closed: every model-facing filesystem tool runs inside the container,
 * so a session whose container cannot boot must not run at all. Reports the
 * reason and requests shutdown (session_shutdown handlers still run); the
 * rethrow keeps the mode's extension-error channel working for hosts that
 * bind neither a shutdown handler nor a UI (print mode), where notify and
 * shutdown would otherwise be silent no-ops.
 */
function failClosed(ctx: ExtensionContext, error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  ctx.ui.notify(`The container did not start; refusing to run unsandboxed.\n${message}`, "error");
  ctx.shutdown();
  throw error;
}

export default function (pi: ExtensionAPI) {
  const localCwd = process.cwd();
  // Normalize tool path arguments at the boundary where model-supplied
  // arguments reach the container-backed tools: convert absolute workspace
  // paths to POSIX spelling; everything else passes through as written.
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
  let fileConfig: ContainerFileConfig = {};
  const skillMounts = emptySkillMountState();

  async function ensureSandbox(): Promise<ContainerSandbox> {
    if (!sandbox) {
      // A Smolfile declares the whole machine (image, resources, egress
      // policy, mounts). Without one, the package's own Smolfile is the
      // default declaration, and an image override swaps just its image.
      const smolfilePath = resolveSmolfile(process.env, fileConfig, localCwd);
      const smolSpec = smolfilePath
        ? loadSmolfile(smolfilePath, process.env)
        : parseSmolfile(DEFAULT_SMOLFILE, "the built-in default Smolfile", process.env);
      if (smolfilePath && smolSpec.image && (process.env.PI_CONTAINER_IMAGE || fileConfig.image)) {
        warn(
          smolfilePath,
          'ignoring "image" from container.json / PI_CONTAINER_IMAGE: the Smolfile declares the machine',
        );
      } else if (!smolfilePath) {
        const imageOverride = resolveImageOverride(process.env, fileConfig);
        if (imageOverride) smolSpec.image = imageOverride;
      }
      // The temp dir and the pi package may be absent; everything else is a
      // plain list. Later entries layer on top of the workspace mount.
      const mounts = [
        tmpDirMount(),
        packageVolume(),
        ...smolSpec.mounts,
        ...resolveMounts(process.env, fileConfig),
        ...skillVolumeArgs(skillMounts),
      ].filter((mount) => mount !== undefined);
      forwardedEnv = resolveForwardedEnv(process.env, fileConfig);
      activeMounts = mounts;
      const spec: SandboxSpec = {
        image: smolSpec.image ?? DEFAULT_IMAGE,
        localCwd,
        mounts,
        resources: smolSpec.resources,
        guestEnv: smolSpec.guestEnv,
        user: smolSpec.user,
        ports: smolSpec.ports,
        init: smolSpec.init,
      };
      sandbox = new ContainerSandbox(spec);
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
      pi.events.emit(CONTAINER_SANDBOX_EVENT, {
        active: true,
        name: active.name,
        guestWorkspace: toPosix(localCwd),
        mounts: activeMounts.map(parseContainerMount),
      } satisfies ContainerSandboxEvent);
    } catch (error) {
      failClosed(ctx, error);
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

  pi.on("before_agent_start", async (event, ctx) => {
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
    let active: ContainerSandbox;
    try {
      active = await ensureSandbox();
    } catch (error) {
      // A fresh machine resolves its image at the registry on first boot, so
      // a failed re-boot means the session would run without its container.
      // Shutdown defers to idle in interactive hosts, so this turn still
      // completes with every tool failing closed.
      failClosed(ctx, error);
    }
    // A fresh boot hands out a new container name; re-announce it so event
    // consumers exec into the live sandbox instead of a deleted container,
    // and refresh the footer status, which still names the deleted machine.
    if (active !== existing) {
      ctx.ui.setStatus(STATUS_KEY, containerStatusText(active.name));
      pi.events.emit(CONTAINER_SANDBOX_EVENT, {
        active: true,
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
          `Machine: ${active.name}`,
          `Image: ${active.image}`,
          `Workspace: ${localCwd} (mounted at the same path in the machine)`,
          `Package mount: ${
            activeMounts.some((mount) => parseContainerMount(mount).guest === GUEST_PACKAGE)
              ? GUEST_PACKAGE
              : "unavailable"
          }`,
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
