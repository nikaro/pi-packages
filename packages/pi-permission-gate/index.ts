import { chmodSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { normalize, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { type AskChoice, AskDialog } from "./ask-dialog.ts";
import { loadConfig, type ResolvedConfig } from "./config.ts";
import { matchPattern } from "./matcher.ts";
import { parseCommand } from "./parser.ts";
import type {
  Authorizer,
  AuthorizerLog,
  AuthorizerVerdict,
  PermissionGateReadyEvent,
} from "./types.ts";
import { PERMISSION_GATE_READY } from "./types.ts";

const DEBUG = process.env.PI_PERMISSION_DEBUG === "1" || process.env.PI_PERMISSION_DEBUG === "true";
function pgLog(...args: unknown[]): void {
  if (!DEBUG) return;
  const ts = new Date().toISOString();
  const line = `[${ts}] [permission-gate] ${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}\n`;
  try {
    const { appendFileSync, mkdirSync } = require("node:fs");
    const { resolve } = require("node:path");
    const dir = resolve(process.env.HOME ?? "/tmp", ".pi/agent/logs");
    mkdirSync(dir, { recursive: true });
    appendFileSync(resolve(dir, "permission-debug.log"), line);
    try {
      chmodSync(resolve(dir, "permission-debug.log"), 0o600);
    } catch {
      // best effort
    }
  } catch {
    console.error("[permission-gate]", ...args);
  }
}

function normalizeForComparison(value: string): string {
  const expanded = value.replace(/^~(?=$|\/)/, homedir());
  const absolute = resolve(expanded);
  try {
    return realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

function normalizePathForRules(input: string, cwd: string): string {
  let value = input.replace(/^~(?=$|\/)/, homedir());
  value = normalize(value);
  try {
    return realpathSync.native(value.startsWith("/") ? value : resolve(cwd, value));
  } catch {
    return value;
  }
}

function isExternalPath(value: string, cwd: string): boolean {
  const resolved = normalizeForComparison(value);
  const resolvedCwd = normalizeForComparison(cwd);
  return !resolved.startsWith(`${resolvedCwd}/`) && resolved !== resolvedCwd;
}

function resolveValue(
  surface: string,
  value: string,
  config: ResolvedConfig,
): { state: "allow" | "deny" | "ask"; reason?: string; matchedPattern?: string } | undefined {
  const rules = config.surfaces.get(surface)?.rules;
  if (!rules) return undefined;

  let lastMatch:
    | { state: "allow" | "deny" | "ask"; reason?: string; matchedPattern?: string }
    | undefined;
  for (const rule of rules) {
    if (matchPattern(rule.pattern, value)) {
      lastMatch = { state: rule.state, reason: rule.reason, matchedPattern: rule.pattern.raw };
    }
  }
  return lastMatch;
}

function isRulePrefixLiteral(patternRaw: string): boolean {
  const firstSpecial = patternRaw.search(/[*?]/);
  if (firstSpecial === -1) return true;
  if (firstSpecial === 0) return false;
  // Must have at least one non-space character before the first wildcard
  return /^\S+/.test(patternRaw.slice(0, firstSpecial));
}

function resolveWithCatchAll(
  surface: string,
  value: string,
  config: ResolvedConfig,
): { state: "allow" | "deny" | "ask"; reason?: string; matchedPattern?: string } {
  const result = resolveValue(surface, value, config);
  if (result) return result;
  const catchAll = resolveValue("*", "*", config);
  return catchAll ?? { state: "ask" };
}

export default function permissionGateExtension(pi: ExtensionAPI): void {
  let config: ResolvedConfig = { authorizerChain: [], surfaces: new Map() };
  let authorizers = new Map<string, Authorizer>();
  let _sessionCtx: ExtensionContext | undefined;
  let _readyEvent: PermissionGateReadyEvent | undefined;

  pi.on("session_start", (_event, ctx) => {
    config = loadConfig(ctx.cwd, ctx.isProjectTrusted());
    authorizers = new Map();
    _sessionCtx = ctx;
    pgLog(
      "session_start: loaded config, surfaces=",
      [...config.surfaces.keys()],
      "chain=",
      config.authorizerChain,
    );

    const event: PermissionGateReadyEvent = {
      sessionId: ctx.sessionManager.getSessionId?.() ?? "",
      registerAuthorizer: (name: string, authorizer: Authorizer) => {
        pgLog("registerAuthorizer:", name);
        authorizers.set(name, authorizer);
        return () => {
          pgLog("unregisterAuthorizer:", name);
          authorizers.delete(name);
        };
      },
    };
    _readyEvent = event;
    pi.events.emit(PERMISSION_GATE_READY, event);
    pgLog("emitted PERMISSION_GATE_READY");
  });

  pi.on("session_shutdown", () => {
    pgLog("session_shutdown");
    config = { authorizerChain: [], surfaces: new Map() };
    authorizers.clear();
    _sessionCtx = undefined;
    _readyEvent = undefined;
  });

  async function runChain(
    surface: string,
    value: string,
    log: AuthorizerLog,
  ): Promise<AuthorizerVerdict | undefined> {
    pgLog("runChain:", surface, value, "chain=", config.authorizerChain, "registered=", [
      ...authorizers.keys(),
    ]);
    for (const name of config.authorizerChain) {
      const authorizer = authorizers.get(name);
      if (!authorizer) {
        pgLog("runChain: authorizer not found:", name);
        continue;
      }
      try {
        pgLog("runChain: calling authorizer:", name);
        const verdict = await authorizer({ surface, value }, log);
        pgLog("runChain: authorizer", name, "returned", verdict.kind);
        if (verdict.kind !== "defer") {
          return verdict;
        }
      } catch (err) {
        pgLog(
          "runChain: authorizer",
          name,
          "threw:",
          err instanceof Error ? err.message : String(err),
        );
        // skip broken authorizers
      }
    }
    return undefined;
  }

  async function askUser(
    ctx: ExtensionContext,
    surface: string,
    value: string,
    reason?: string,
  ): Promise<{ ok: boolean; reason?: string }> {
    if (!ctx.hasUI) return { ok: false, reason: "non-interactive session" };
    try {
      let choice: string | undefined;
      if (ctx.mode === "tui") {
        // Custom dialog: pi's selector paints its whole title bold, which is
        // what made the ask render bold wall-to-wall
        choice = await ctx.ui.custom<AskChoice | undefined>(
          (tui, theme, _keybindings, done) =>
            new AskDialog(theme, { surface, value, reason }, done, () => tui.requestRender()),
          { overlay: false },
        );
      } else {
        const message = `${value}${reason ? `\n\n${reason}` : ""}\n\nAllow this ${surface} action?`;
        choice = await ctx.ui.select(`Permission gate: ${surface}\n${message}`, [
          "Allow",
          "Deny",
          "Deny with reason…",
        ]);
      }
      const wantsReason = choice === "deny-reason" || choice?.includes("…");
      if (choice?.toLowerCase() === "allow") return { ok: true };
      if (!wantsReason) return { ok: false };
      // Dismissing the reason input means "no explanation", not cancelling the denial
      const why = (await ctx.ui.input("Reason (empty = no explanation)"))?.trim();
      return { ok: false, reason: why || undefined };
    } catch {
      return { ok: false };
    }
  }

  async function handleAsk(
    surface: string,
    value: string,
    ctx: ExtensionContext,
    reason?: string,
  ): Promise<{ block?: boolean; reason?: string } | undefined> {
    const log: AuthorizerLog = {
      review: (event, details) => {
        // no-op — minimal gate, no persistent logging
        void event;
        void details;
      },
      debug: (event, details) => {
        void event;
        void details;
      },
    };

    const chainResult = await runChain(surface, value, log);

    if (chainResult) {
      if (chainResult.kind === "allow") return {}; // chain decided allow
      if (chainResult.kind === "deny") {
        return {
          block: true,
          reason: chainResult.reason ?? `Permission gate: ${surface} denied by chain`,
        };
      }
    }

    // All deferred — ask user
    const answer = await askUser(ctx, surface, value, reason);
    if (answer.ok) return {}; // user approved
    return {
      block: true,
      reason: answer.reason
        ? `Permission gate: ${surface} rejected: ${answer.reason}`
        : `Permission gate: ${surface} rejected`,
    };
  }

  pi.on("tool_call", async (event, ctx) => {
    if (!config.surfaces.size) return undefined;

    // Bash
    if (isToolCallEventType("bash", event)) {
      const command = event.input.command;
      pgLog("tool_call bash:", command);
      if (typeof command !== "string" || command.trim() === "") {
        pgLog("bash: empty command, skipping");
        return undefined;
      }

      const parsed = parseCommand(command);
      pgLog(
        "bash: segments=",
        parsed.segments.map((s) => s.raw),
      );
      // Unresolvable syntax (heredocs, unbalanced substitution) means the segment
      // list may not cover everything bash would execute: force the ask path.
      let hasAsk = parsed.unresolved.length > 0;
      let askReason: string | undefined;
      if (hasAsk) {
        pgLog("bash: unresolved syntax, forcing ask:", parsed.unresolved);
      }

      for (const segment of parsed.segments) {
        const result = resolveWithCatchAll("bash", segment.raw, config);
        pgLog("bash resolve:", segment.raw, "→", result.state, result.reason ?? "");

        if (result.state === "deny") {
          return {
            block: true,
            reason: result.reason ?? `Permission gate: bash command denied`,
          };
        }
        if (result.state === "ask") {
          hasAsk = true;
          askReason ??= result.reason;
        } else if (
          result.state === "allow" &&
          result.matchedPattern &&
          !isRulePrefixLiteral(result.matchedPattern)
        ) {
          hasAsk = true;
          askReason ??= `Bash rule "${result.matchedPattern}" does not start with a command word`;
        }
      }

      if (hasAsk) {
        pgLog("bash: hasAsk=true, entering handleAsk");
        return handleAsk("bash", command, ctx, askReason);
      }

      pgLog("bash: all segments allowed");
      return {}; // evaluated: all segments allowed
    }

    // Path-based tools: read, write, edit
    const _pathTools = ["read", "write", "edit"] as const;
    const toolName = event.toolName;
    // TypeScript narrowing won't work for the array check, so we handle each
    if (
      isToolCallEventType("read", event) ||
      isToolCallEventType("write", event) ||
      isToolCallEventType("edit", event)
    ) {
      const path = (event.input as { path?: string }).path;
      pgLog("tool_call", event.toolName, "path=", path);
      if (typeof path !== "string") {
        pgLog("path tool: no path, skipping");
        return undefined;
      }

      const normPath = normalizePathForRules(path, ctx.cwd);

      // Always check path surface first
      const pathResult = resolveValue("path", normPath, config);
      if (pathResult?.state === "deny") {
        return {
          block: true,
          reason: pathResult.reason ?? `Permission gate: path denied`,
        };
      }

      // Check external_directory surfaces for paths outside cwd
      const isRead = toolName === "read";
      const extSurface = isRead ? "external_directory_read" : "external_directory";

      if (isExternalPath(path, ctx.cwd)) {
        // Try the read/write-specific surface first
        let extResult = resolveValue(extSurface, normPath, config);
        // Fall back to generic external_directory
        if (!extResult) {
          extResult = resolveValue("external_directory", path, config);
        }

        if (extResult?.state === "deny") {
          return {
            block: true,
            reason: extResult.reason ?? `Permission gate: external path denied`,
          };
        }
        if (extResult?.state === "ask" || pathResult?.state === "ask") {
          return handleAsk(
            extSurface,
            path,
            ctx,
            (extResult?.state === "ask" ? extResult : pathResult)?.reason,
          );
        }
      } else {
        if (pathResult?.state === "ask") {
          return handleAsk("path", path, ctx, pathResult?.reason);
        }
      }

      const catchAllResult = resolveValue("*", toolName, config);
      if (catchAllResult?.state === "deny") {
        return {
          block: true,
          reason: catchAllResult.reason ?? `Permission gate: ${toolName} denied`,
        };
      }
      if (catchAllResult?.state === "ask") {
        return handleAsk("*", toolName, ctx, catchAllResult.reason);
      }

      return {}; // evaluated: path allowed
    }

    // Catch-all for other tools
    pgLog("tool_call catch-all:", toolName);
    const catchAllResult = resolveValue("*", toolName, config);
    if (catchAllResult?.state === "deny") {
      return {
        block: true,
        reason: catchAllResult.reason ?? `Permission gate: ${toolName} denied`,
      };
    }
    if (catchAllResult?.state === "ask") {
      return handleAsk("*", toolName, ctx, catchAllResult.reason);
    }

    return {}; // evaluated: catch-all allowed
  });
}
