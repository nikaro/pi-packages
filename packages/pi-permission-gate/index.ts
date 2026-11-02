/**
 * The permission gate extension.
 *
 * Before every tool call, the gate checks the permission rules and returns
 * one of three verdicts:
 *   - allow: the call goes through
 *   - deny: the call is blocked, with a reason for the model
 *   - ask: the authorizer chain or the user decides
 *
 * Tool calls fall into three groups, each with its own set of rules
 * (called a "surface"):
 *   - bash commands, checked one command at a time
 *   - file tools (read, write, edit), checked by path — paths outside the
 *     project have their own surfaces
 *   - any other tool, checked by tool name against the "*" surface
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { normalize, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { type AskChoice, AskDialog } from "./ask-dialog.ts";
import { loadConfig, type ResolvedConfig } from "./config.ts";
import { createLogger } from "./log.ts";
import { matchPattern } from "./matcher.ts";
import { parseCommand } from "./parser.ts";
import type {
  Authorizer,
  AuthorizerLog,
  AuthorizerVerdict,
  PermissionGateReadyEvent,
} from "./types.ts";
import { PERMISSION_GATE_READY } from "./types.ts";

const logger = createLogger("permission-gate");

/** Status bar key for the permanent "chain is armed" indicator. */
const STATUS_KEY = "pi-permission-gate";

// Nerd Font verified seal (md-check_decagram): the armed authorizers are
// what grants approvals. One-line swap if the font lacks the glyph.
const STATUS_ICON = "\u{f0791}";
// Braille spinner frames; the seal swaps for a cycling frame while the
// authorizer chain is running, so a slow review reads as activity.
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_INTERVAL_MS = 100;
// Bright black reads as grey: de-emphasizes the manual-mode entry, since
// nothing is watching over the asks then.
const STATUS_DIM = "\x1b[90m";
const STATUS_RESET = "\x1b[39m";

/**
 * Block a tool call because a rule says deny: log the decision with the
 * matched pattern, then return the block result with its reason.
 */
function deniedByRule(
  surface: string,
  value: string,
  result: { reason?: string; matchedPattern?: string },
  fallbackReason: string,
): { block: true; reason: string } {
  const reason = result.reason ?? fallbackReason;
  logger.info("deny", surface, value, `rule "${result.matchedPattern ?? "?"}":`, reason);
  return { block: true, reason };
}

/**
 * Turn a path into its real form: expand ~, make it absolute, and follow
 * symlinks. Rules match against this form, so a symlink cannot disguise
 * what a path really is. Paths that do not exist keep their unresolved
 * absolute form.
 */
function normalizeForComparison(value: string): string {
  const expanded = value.replace(/^~(?=$|\/)/, homedir());
  const absolute = resolve(expanded);
  try {
    return realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

/** Same as normalizeForComparison, but relative paths resolve against `cwd`. */
function normalizePathForRules(input: string, cwd: string): string {
  let value = input.replace(/^~(?=$|\/)/, homedir());
  value = normalize(value);
  try {
    return realpathSync.native(value.startsWith("/") ? value : resolve(cwd, value));
  } catch {
    return value;
  }
}

/** True when a path points outside the project directory (after resolving symlinks). */
function isExternalPath(value: string, cwd: string): boolean {
  const resolved = normalizeForComparison(value);
  const resolvedCwd = normalizeForComparison(cwd);
  return !resolved.startsWith(`${resolvedCwd}/`) && resolved !== resolvedCwd;
}

/**
 * Find the verdict for a value on one surface. Rules are checked in order and
 * the last matching one wins. Returns undefined when no rule matches, so
 * callers can fall back to their catch-all.
 */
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
  // Last match wins: keep checking after a hit, a later rule may override it
  for (const rule of rules) {
    if (matchPattern(rule.pattern, value)) {
      lastMatch = { state: rule.state, reason: rule.reason, matchedPattern: rule.pattern.raw };
    }
  }
  return lastMatch;
}

/**
 * True when a bash rule starts with a plain command word before any
 * wildcard, like "ls *". Rules like "* foo" or "*foo" can match any
 * command, so an allow rule without a leading command word is not trusted
 * to allow on its own (see the bash handling below).
 */
function isRulePrefixLiteral(patternRaw: string): boolean {
  const firstSpecial = patternRaw.search(/[*?]/);
  if (firstSpecial === -1) return true;
  if (firstSpecial === 0) return false;
  // At least one non-space character before the first wildcard
  return /^\S+/.test(patternRaw.slice(0, firstSpecial));
}

/**
 * Resolve a value against a surface. When no rule on that surface matches,
 * fall back to the catch-all surface's "*" rule; when there is none of
 * those either, ask.
 */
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

/**
 * Set up the gate: load the rules when a session starts, then check every
 * tool call against them.
 */
export default function permissionGateExtension(pi: ExtensionAPI): void {
  let config: ResolvedConfig = { authorizerChain: [], surfaces: new Map() };
  let authorizers = new Map<string, Authorizer>();
  let _sessionCtx: ExtensionContext | undefined;
  let _readyEvent: PermissionGateReadyEvent | undefined;
  // Toggled mid-session by /review:manual and /review:auto. Rules still
  // decide allow/deny as usual, but authorizers are skipped so every ask
  // reaches the user directly. Resets when a new session starts.
  let manualReview = false;
  // In-flight chain runs. The first run starts the spinner timer, the last
  // one to finish stops it; the count keeps parallel asks from clobbering
  // each other's indicator.
  let reviewing = 0;
  let spinnerFrame = 0;
  let spinnerTimer: ReturnType<typeof setInterval> | undefined;

  /**
   * Keep the status bar showing who answers asks: the registered authorizers
   * (e.g. "auto-review"), or "manual-review" while manual review puts every
   * ask in the user's hands. Only hidden when nothing watches at all, so the
   * indicator doubles as a "who is watching" readout. Best effort only: a UI
   * problem must never affect the gate.
   */
  function updateChainStatus(): void {
    const ctx = _sessionCtx;
    if (!ctx?.hasUI) return;
    try {
      const label = manualReview ? "manual-review" : [...authorizers.keys()].join(", ");
      if (!label) {
        ctx.ui.setStatus(STATUS_KEY, undefined);
        return;
      }
      const icon = reviewing > 0 ? SPINNER_FRAMES[spinnerFrame] : STATUS_ICON;
      const text = `${icon}\u2009${label}`;
      ctx.ui.setStatus(STATUS_KEY, manualReview ? `${STATUS_DIM}${text}${STATUS_RESET}` : text);
    } catch {
      // best effort only
    }
  }

  /** Stop the spinner timer and forget in-flight runs; used on session boundaries. */
  function resetSpinner(): void {
    reviewing = 0;
    if (spinnerTimer) {
      clearInterval(spinnerTimer);
      spinnerTimer = undefined;
    }
  }

  /** Count one more running chain and start cycling the status icon on the first. */
  function startSpinner(): void {
    reviewing += 1;
    if (reviewing > 1) return;
    spinnerFrame = 0;
    updateChainStatus();
    spinnerTimer = setInterval(() => {
      spinnerFrame = (spinnerFrame + 1) % SPINNER_FRAMES.length;
      updateChainStatus();
    }, SPINNER_INTERVAL_MS);
  }

  /** Count one fewer running chain and restore the static seal after the last. */
  function stopSpinner(): void {
    if (reviewing > 0) reviewing -= 1;
    if (reviewing > 0 || !spinnerTimer) return;
    clearInterval(spinnerTimer);
    spinnerTimer = undefined;
    updateChainStatus();
  }

  pi.registerCommand("review:manual", {
    description: "Skip the authorizer chain so every ask comes to you",
    handler: async (_args, ctx) => {
      manualReview = true;
      ctx.ui.notify(
        "Permission gate: manual review — authorizer chain skipped, asks go to you",
        "warning",
      );
      updateChainStatus();
    },
  });

  pi.registerCommand("review:auto", {
    description: "Hand asks to the authorizer chain again",
    handler: async (_args, ctx) => {
      manualReview = false;
      ctx.ui.notify("Permission gate: auto review — authorizer chain active", "info");
      updateChainStatus();
    },
  });

  pi.on("session_start", (_event, ctx) => {
    config = loadConfig(ctx.cwd, ctx.isProjectTrusted());
    authorizers = new Map();
    _sessionCtx = ctx;
    manualReview = false;
    resetSpinner();
    logger.debug(
      "session_start: loaded config, surfaces=",
      [...config.surfaces.keys()],
      "chain=",
      config.authorizerChain,
    );

    const event: PermissionGateReadyEvent = {
      sessionId: ctx.sessionManager.getSessionId?.() ?? "",
      registerAuthorizer: (name: string, authorizer: Authorizer) => {
        logger.debug("registerAuthorizer:", name);
        authorizers.set(name, authorizer);
        return () => {
          logger.debug("unregisterAuthorizer:", name);
          authorizers.delete(name);
        };
      },
    };
    _readyEvent = event;
    // Tell authorizer extensions (like auto-review) they can register now
    pi.events.emit(PERMISSION_GATE_READY, event);
    logger.debug("emitted PERMISSION_GATE_READY");
    // After the emit: the ready handlers above register synchronously, so
    // the status shows the authorizers that just signed up
    updateChainStatus();
  });

  pi.on("session_shutdown", () => {
    logger.debug("session_shutdown");
    resetSpinner();
    try {
      _sessionCtx?.ui.setStatus(STATUS_KEY, undefined);
    } catch {
      // best effort only
    }
    config = { authorizerChain: [], surfaces: new Map() };
    authorizers.clear();
    _sessionCtx = undefined;
    _readyEvent = undefined;
  });

  /**
   * Ask each authorizer in the chain, in order, until one gives a real
   * answer: the first allow or deny wins. An authorizer that throws is
   * skipped. Returns undefined when every authorizer deferred or none ran,
   * meaning the user has to decide.
   */
  async function runChain(
    surface: string,
    value: string,
    log: AuthorizerLog,
  ): Promise<AuthorizerVerdict | undefined> {
    if (manualReview) return undefined;
    logger.debug("runChain:", surface, value, "chain=", config.authorizerChain, "registered=", [
      ...authorizers.keys(),
    ]);
    startSpinner();
    try {
      for (const name of config.authorizerChain) {
        const authorizer = authorizers.get(name);
        if (!authorizer) {
          logger.debug("runChain: authorizer not found:", name);
          continue;
        }
        try {
          logger.debug("runChain: calling authorizer:", name);
          const verdict = await authorizer({ surface, value }, log);
          logger.debug("runChain: authorizer", name, "returned", verdict.kind);
          if (verdict.kind !== "defer") {
            return verdict;
          }
        } catch (err) {
          logger.debug(
            "runChain: authorizer",
            name,
            "threw:",
            err instanceof Error ? err.message : String(err),
          );
          // skip broken authorizers
        }
      }
    } finally {
      stopSpinner();
    }
    return undefined;
  }

  /**
   * Show the ask to the user and return their answer. In a session without
   * a UI there is nobody to ask, so the answer is no.
   */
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
        // Own dialog: pi's selector renders its whole title bold
        choice = await ctx.ui.custom<AskChoice | undefined>(
          (tui, theme, _keybindings, done) =>
            new AskDialog(theme, { surface, value, reason }, done, () => tui.requestRender()),
          {
            overlay: false,
            blocked: { kind: "permission", message: `Permission gate: ${surface}` },
          },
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
      // Dismissing the reason input means "no explanation", not cancelling
      const why = (await ctx.ui.input("Reason (empty = no explanation)"))?.trim();
      return { ok: false, reason: why || undefined };
    } catch {
      return { ok: false };
    }
  }

  /**
   * Handle a rule that says ask: try the authorizer chain first, then the
   * user. Returns the block result when the answer is no.
   */
  async function handleAsk(
    surface: string,
    value: string,
    ctx: ExtensionContext,
    reason?: string,
  ): Promise<{ block?: boolean; reason?: string } | undefined> {
    // The gate has no events of its own to report; authorizers that want
    // logging bring their own logger
    const log: AuthorizerLog = {
      review: (event, details) => {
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
        const reason = chainResult.reason ?? `Permission gate: ${surface} denied by chain`;
        logger.info("deny", surface, value, "chain:", reason);
        return { block: true, reason };
      }
    }

    // No authorizer decided — ask the user
    const answer = await askUser(ctx, surface, value, reason);
    logger.info(
      "ask",
      surface,
      value,
      "→",
      answer.ok ? "allowed by user" : answer.reason ? `denied: ${answer.reason}` : "denied",
    );
    if (answer.ok) return {}; // user approved
    return {
      block: true,
      reason: answer.reason
        ? `Permission gate: ${surface} rejected: ${answer.reason}`
        : `Permission gate: ${surface} rejected`,
    };
  }

  pi.on("tool_call", async (event, ctx) => {
    // No rules loaded (no config file): the gate stays out of the way
    if (!config.surfaces.size) return undefined;

    // Bash commands: checked one command at a time
    if (isToolCallEventType("bash", event)) {
      const command = event.input.command;
      logger.debug("tool_call bash:", command);
      if (typeof command !== "string" || command.trim() === "") {
        logger.debug("bash: empty command, skipping");
        return undefined;
      }

      const parsed = parseCommand(command);
      logger.debug(
        "bash: segments=",
        parsed.segments.map((s) => s.raw),
      );
      // When the parser could not classify everything (heredocs, unclosed
      // substitutions), the segment list may miss commands: ask instead of
      // allowing.
      let hasAsk = parsed.unresolved.length > 0;
      let askReason: string | undefined;
      if (hasAsk) {
        logger.debug("bash: unresolved syntax, forcing ask:", parsed.unresolved);
      }

      for (const segment of parsed.segments) {
        const result = resolveWithCatchAll("bash", segment.raw, config);
        logger.debug("bash resolve:", segment.raw, "→", result.state, result.reason ?? "");

        if (result.state === "deny") {
          return deniedByRule("bash", segment.raw, result, "Permission gate: bash command denied");
        }
        if (result.state === "ask") {
          hasAsk = true;
          askReason ??= result.reason;
        } else if (
          result.state === "allow" &&
          result.matchedPattern &&
          !isRulePrefixLiteral(result.matchedPattern)
        ) {
          // An allow rule that starts with a wildcard could match any
          // command: ask instead of silently allowing
          hasAsk = true;
          askReason ??= `Bash rule "${result.matchedPattern}" does not start with a command word`;
        }
      }

      if (hasAsk) {
        logger.debug("bash: hasAsk=true, entering handleAsk");
        return handleAsk("bash", command, ctx, askReason);
      }

      logger.debug("bash: all segments allowed");
      return {}; // allowed: every segment matched an allow rule
    }

    // File tools (read, write, edit): checked by path
    const toolName = event.toolName;
    // isToolCallEventType only narrows one literal tool name at a time, so
    // check each tool separately
    if (
      isToolCallEventType("read", event) ||
      isToolCallEventType("write", event) ||
      isToolCallEventType("edit", event)
    ) {
      const path = (event.input as { path?: string }).path;
      logger.debug("tool_call", event.toolName, "path=", path);
      if (typeof path !== "string") {
        logger.debug("path tool: no path, skipping");
        return undefined;
      }

      const normPath = normalizePathForRules(path, ctx.cwd);

      // Check the path surface first
      const pathResult = resolveValue("path", normPath, config);
      if (pathResult?.state === "deny") {
        return deniedByRule("path", path, pathResult, "Permission gate: path denied");
      }

      // Paths outside the project get their own surfaces
      const isRead = toolName === "read";
      const extSurface = isRead ? "external_directory_read" : "external_directory";

      if (isExternalPath(path, ctx.cwd)) {
        // Try the read/write-specific surface first
        let extResult = resolveValue(extSurface, normPath, config);
        // Fall back to the generic external_directory surface
        if (!extResult) {
          extResult = resolveValue("external_directory", path, config);
        }

        if (extResult?.state === "deny") {
          return deniedByRule(extSurface, path, extResult, "Permission gate: external path denied");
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

      // No path rule asked: fall back to the "*" surface, matched by tool
      // name
      const catchAllResult = resolveValue("*", toolName, config);
      if (catchAllResult?.state === "deny") {
        return deniedByRule("*", toolName, catchAllResult, `Permission gate: ${toolName} denied`);
      }
      if (catchAllResult?.state === "ask") {
        return handleAsk("*", toolName, ctx, catchAllResult.reason);
      }

      return {}; // allowed: path and catch-all rules all agree
    }

    // Any other tool: only the "*" surface applies, matched by tool name
    logger.debug("tool_call catch-all:", toolName);
    const catchAllResult = resolveValue("*", toolName, config);
    if (catchAllResult?.state === "deny") {
      return deniedByRule("*", toolName, catchAllResult, `Permission gate: ${toolName} denied`);
    }
    if (catchAllResult?.state === "ask") {
      return handleAsk("*", toolName, ctx, catchAllResult.reason);
    }

    return {}; // allowed: catch-all says allow
  });
}
