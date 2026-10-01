import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import {
  type AgentToolResult,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  createBashToolDefinition,
  isToolCallEventType,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

import { type SandboxConfig, loadConfig } from "./config.ts";
import {
  allowsAllDomains,
  canonicalizePath,
  decideWritePolicy,
  domainIsAllowed,
  extractDomainsFromCommand,
  matchesPattern,
} from "./policy.ts";
import {
  createSandboxedBashOps,
  initializeSandbox,
  supportsNodeEnvProxy,
  type SandboxManagerInstance,
} from "./sandbox-runtime.ts";

// Nerd Font glyphs: closed lock while the sandbox is on, open lock while off;
// one-line swaps if the font lacks them.
const ICON_LOCKED = "\uf023";
const ICON_UNLOCKED = "\uf09c";
const STATUS_KEY = "sandbox";
// Green marks the active boundary; red + open lock makes an unsandboxed
// session visible at a glance.
const COLOR_ACTIVE = "\x1b[32m";
const COLOR_INACTIVE = "\x1b[31m";
const COLOR_RESET = "\x1b[39m";

/** Status bar text: green closed lock while on, red open lock while off. */
export function statusText(active: boolean): string {
  const color = active ? COLOR_ACTIVE : COLOR_INACTIVE;
  const icon = active ? ICON_LOCKED : ICON_UNLOCKED;
  return `${color}${icon} ${active ? "sandboxed" : "unsandboxed"}${COLOR_RESET}`;
}

export default function (pi: ExtensionAPI) {
  // Upstream ASRT exposes the manager as a process-wide singleton.
  const sandboxManager: SandboxManagerInstance = SandboxManager;

  const localCwd = process.cwd();
  const userShellPath = SettingsManager.create(localCwd).getShellPath();
  const localBash = createBashToolDefinition(localCwd, { shellPath: userShellPath });

  let sandboxInitialized = false;
  // /sandbox:enable and /sandbox:disable override this; undefined follows
  // sandbox.json's `enabled`. Reset on
  // session start and shutdown, so a toggle never outlives its session.
  let userEnabled: boolean | undefined;

  function isActive(config: SandboxConfig): boolean {
    return userEnabled ?? config.enabled === true;
  }

  function updateStatus(ctx: ExtensionContext, active: boolean) {
    // No extra gap: the lock glyph carries its own visual padding.
    ctx.ui.setStatus(STATUS_KEY, statusText(active));
  }

  function warnIfAllDomainsAllowed(ctx: ExtensionContext): void {
    const config = loadConfig(ctx.cwd, ctx.isProjectTrusted());
    if (allowsAllDomains(config.network?.allowedDomains)) {
      ctx.ui.notify(
        'Sandbox network policy allows all domains (allowedDomains contains "*").',
        "warning",
      );
    }
  }

  async function enableSandbox(ctx: ExtensionContext, setProxyEnvironment: boolean): Promise<void> {
    const config = loadConfig(ctx.cwd, ctx.isProjectTrusted());
    try {
      // Re-enabling after /sandbox:disable reuses the live manager; only the
      // first enable (or a retry after failed init) pays for setup.
      if (!sandboxInitialized) {
        await initializeSandbox(sandboxManager, config);
      }
      if (setProxyEnvironment && supportsNodeEnvProxy(process.versions.node)) {
        process.env.NODE_USE_ENV_PROXY ??= "1";
      }
      userEnabled = true;
      sandboxInitialized = true;
      warnIfAllDomainsAllowed(ctx);
      updateStatus(ctx, true);
    } catch (error) {
      sandboxInitialized = false;
      updateStatus(ctx, false);
      ctx.ui.notify(
        `Sandbox initialization failed: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  pi.registerCommand("sandbox:enable", {
    description: "Enable OS-level sandboxing for bash commands",
    handler: async (_args, ctx) => {
      await enableSandbox(ctx, true);
    },
  });

  pi.registerCommand("sandbox:disable", {
    description: "Disable OS-level sandboxing for bash commands; bash runs unconfined",
    handler: async (_args, ctx) => {
      // The manager stays initialized, so re-enabling is instant
      userEnabled = false;
      updateStatus(ctx, false);
      ctx.ui.notify("Sandbox off — bash runs unsandboxed", "warning");
    },
  });

  pi.registerTool({
    ...localBash,
    label: "bash (sandboxed)",
    async execute(id, params, signal, onUpdate, ctx) {
      const config = loadConfig(ctx.cwd, ctx.isProjectTrusted());
      const active = isActive(config);
      const runBash = () => {
        if (!active || !sandboxInitialized) {
          if (active) {
            throw new Error(
              "Sandbox initialization failed. Bash is unavailable. " +
                "Run /sandbox:enable to enable it, or set enabled: false in sandbox.json to use unconfined bash.",
            );
          }
          return localBash.execute(id, params, signal, onUpdate, ctx);
        }
        return createBashToolDefinition(localCwd, {
          operations: createSandboxedBashOps(
            sandboxManager,
            userShellPath,
            config.network?.sshProxy !== false,
          ),
          shellPath: userShellPath,
        }).execute(id, params, signal, onUpdate, ctx);
      };

      let result: AgentToolResult<any>;
      try {
        result = await runBash();
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("Operation not permitted")) {
          throw error;
        }
        result = {
          content: [
            {
              type: "text",
              text: `Error: Command failed with OS-level sandbox restriction: ${error.message}`,
            },
          ],
          details: {},
        };
      }
      return result;
    },
  });

  pi.on("user_bash", async (event, ctx) => {
    const config = loadConfig(ctx.cwd, ctx.isProjectTrusted());
    if (!isActive(config) || !sandboxInitialized) return;
    if (config.sandboxUserShell !== true) return;
    for (const domain of extractDomainsFromCommand(event.command)) {
      if (!domainIsAllowed(domain, config.network?.allowedDomains ?? [])) {
        return {
          result: {
            output: `Blocked: "${domain}" is not in allowedDomains.`,
            exitCode: 1,
            cancelled: false,
            truncated: false,
          },
        };
      }
    }
    return {
      operations: createSandboxedBashOps(
        sandboxManager,
        userShellPath,
        config.network?.sshProxy !== false,
      ),
    };
  });

  pi.on("tool_call", async (event, ctx) => {
    const config = loadConfig(ctx.cwd, ctx.isProjectTrusted());
    if (!isActive(config)) return;

    if (sandboxInitialized && isToolCallEventType("bash", event)) {
      for (const domain of extractDomainsFromCommand(event.input.command)) {
        if (!domainIsAllowed(domain, config.network?.allowedDomains ?? [])) {
          return {
            block: true,
            reason: `Sandbox: network access to "${domain}" is blocked.`,
          };
        }
      }
    }

    if (
      isToolCallEventType("read", event) ||
      isToolCallEventType("grep", event) ||
      isToolCallEventType("find", event) ||
      isToolCallEventType("ls", event)
    ) {
      const input = event.input as { path?: string };
      const path = canonicalizePath(input.path || ".");
      const effectiveReadPaths = [
        ...(config.filesystem?.allowRead ?? []),
        ...(config.filesystem?.allowWrite ?? []),
      ];
      if (!matchesPattern(path, effectiveReadPaths)) {
        return {
          block: true,
          reason: `Sandbox: read access denied for "${path}".`,
        };
      }
    }

    if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
      const path = canonicalizePath((event.input as { path: string }).path);
      const policy = decideWritePolicy(
        path,
        config.filesystem?.allowWrite ?? [],
        config.filesystem?.denyWrite ?? [],
      );
      if (policy === "deny" || policy === "block") {
        return {
          block: true,
          reason: `Sandbox: write access denied for "${path}".`,
        };
      }
    }
  });

  pi.on("session_start", async (_event, ctx) => {
    userEnabled = undefined;
    if (!loadConfig(ctx.cwd, ctx.isProjectTrusted()).enabled) {
      updateStatus(ctx, false);
      ctx.ui.notify("Sandbox disabled via config", "info");
      return;
    }
    const platform = process.platform;
    if (platform !== "darwin" && platform !== "linux") {
      updateStatus(ctx, false);
      ctx.ui.notify(`Sandbox not supported on ${platform}`, "warning");
      return;
    }
    await enableSandbox(ctx, true);
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    userEnabled = undefined;
    ctx.ui.setStatus(STATUS_KEY, undefined);
    if (!sandboxInitialized) return;
    sandboxInitialized = false;
    try {
      await sandboxManager.reset();
    } catch {
      // Ignore cleanup errors.
    }
  });
}
