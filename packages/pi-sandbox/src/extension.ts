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

import { loadConfig } from "./config.ts";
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

// nf-fa-lock (U+F023); kept as one constant so a missing-glyph font is a one-line swap
const STATUS_ICON = "\uf023";
const STATUS_KEY = "sandbox";
// Red: the entry marks an active security boundary, worth noticing at a glance.
const STATUS_COLOR = "\x1b[31m";
const STATUS_RESET = "\x1b[39m";

export default function (pi: ExtensionAPI) {
  // Upstream ASRT exposes the manager as a process-wide singleton.
  const sandboxManager: SandboxManagerInstance = SandboxManager;

  const localCwd = process.cwd();
  const userShellPath = SettingsManager.create(localCwd).getShellPath();
  const localBash = createBashToolDefinition(localCwd, { shellPath: userShellPath });

  let sandboxEnabled = false;
  let sandboxInitialized = false;

  function updateStatus(ctx: ExtensionContext, enabled: boolean) {
    // No extra gap: the lock glyph carries its own visual padding.
    ctx.ui.setStatus(
      STATUS_KEY,
      enabled ? `${STATUS_COLOR}${STATUS_ICON} sandboxed${STATUS_RESET}` : undefined,
    );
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
      await initializeSandbox(sandboxManager, config);
      if (setProxyEnvironment && supportsNodeEnvProxy(process.versions.node)) {
        process.env.NODE_USE_ENV_PROXY ??= "1";
      }
      sandboxEnabled = true;
      sandboxInitialized = true;
      warnIfAllDomainsAllowed(ctx);
      updateStatus(ctx, true);
    } catch (error) {
      sandboxEnabled = false;
      sandboxInitialized = false;
      updateStatus(ctx, false);
      ctx.ui.notify(
        `Sandbox initialization failed: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  pi.registerTool({
    ...localBash,
    label: "bash (sandboxed)",
    async execute(id, params, signal, onUpdate, ctx) {
      const runBash = () => {
        if (!sandboxEnabled || !sandboxInitialized) {
          if (loadConfig(ctx.cwd, ctx.isProjectTrusted()).enabled) {
            throw new Error(
              "Sandbox initialization failed. Bash is unavailable. " +
                "Disable sandbox in config (enabled: false) to use unconfined bash.",
            );
          }
          return localBash.execute(id, params, signal, onUpdate, ctx);
        }
        return createBashToolDefinition(localCwd, {
          operations: createSandboxedBashOps(
            sandboxManager,
            userShellPath,
            loadConfig(ctx.cwd, ctx.isProjectTrusted()).network?.sshProxy !== false,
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
    if (!sandboxEnabled || !sandboxInitialized) return;

    const config = loadConfig(ctx.cwd, ctx.isProjectTrusted());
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
    if (!sandboxEnabled) return;
    const config = loadConfig(ctx.cwd, ctx.isProjectTrusted());
    if (!config.enabled) return;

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
    if (!loadConfig(ctx.cwd, ctx.isProjectTrusted()).enabled) {
      sandboxEnabled = false;
      ctx.ui.notify("Sandbox disabled via config", "info");
      return;
    }
    const platform = process.platform;
    if (platform !== "darwin" && platform !== "linux") {
      ctx.ui.notify(`Sandbox not supported on ${platform}`, "warning");
      return;
    }
    await enableSandbox(ctx, true);
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    if (!sandboxInitialized) return;
    sandboxEnabled = false;
    sandboxInitialized = false;
    updateStatus(ctx, false);
    try {
      await sandboxManager.reset();
    } catch {
      // Ignore cleanup errors.
    }
  });
}
