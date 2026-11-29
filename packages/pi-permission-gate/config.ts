/**
 * Load and validate the permissions.json files.
 *
 * Rules come from two files: the user's global config in the pi agent
 * directory, and an optional project config in <project>/.pi/permissions.json
 * (only when the project is trusted). Project rules are added after the
 * global ones, and the last matching rule wins, so projects can override
 * the global rules.
 *
 * Everything here fails safe: any invalid value becomes "ask", so a broken
 * config can never silently allow something.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import { createLogger } from "./log.ts";
import { type CompiledPattern, compilePattern } from "./matcher.ts";
import type {
  AskWithReason,
  DenyWithReason,
  PermissionConfig,
  PermissionState,
  PermissionValue,
  ResolvedRule,
  SurfaceConfig,
} from "./types.ts";

/** One surface with its rules, compiled and validated. */
export interface SurfaceRules {
  surface: string;
  rules: {
    pattern: CompiledPattern;
    state: PermissionState;
    reason?: string;
  }[];
}

const logger = createLogger("permission-gate");

const VALID_STATES = new Set<string>(["allow", "deny", "ask"]);

// Marker for a config file that exists but cannot be used (bad JSON, wrong
// shape). Callers then ask for everything instead of trusting an empty config.
const BROKEN = Symbol("permission-gate-broken-config");
type RawConfig = PermissionConfig | typeof BROKEN | undefined;

// Used when the global config is broken: every surface asks. The path
// surface is listed so read/write/edit asks show the file path, not just
// the tool name.
const ASK_ALL_FLOOR: Record<string, Record<string, PermissionValue>> = {
  "*": { "*": "ask" },
  path: { "*": "ask" },
};

/** Tell the user about a config problem, on screen and in the log. */
function warnConfig(source: string, message: string): void {
  console.error(`[permission-gate] ${source}: ${message}`);
  // console.error is easy to miss in the TUI; warnings are the main info-log
  // signal for configs that silently degrade to ask
  logger.info("config warning:", `${source}: ${message}`);
}

/**
 * Turn one rule value from the config file into a state and an optional
 * reason. Invalid values get a warning and become "ask".
 */
function normalizeValue(
  value: PermissionValue,
  source: string,
  surface: string,
  pattern: string,
): ResolvedRule {
  let state: unknown;
  let reason: string | undefined;
  if (typeof value === "string") {
    state = value;
  } else if (typeof value === "object" && value !== null && "action" in value) {
    const action = value as DenyWithReason | AskWithReason;
    state = action.action;
    reason = action.reason;
  } else {
    warnConfig(
      source,
      `surface "${surface}", pattern "${pattern}": invalid rule value ${JSON.stringify(value)}, treating as ask`,
    );
    return { state: "ask" };
  }
  if (typeof state !== "string" || !VALID_STATES.has(state)) {
    warnConfig(
      source,
      `surface "${surface}", pattern "${pattern}": invalid state ${JSON.stringify(state)}, treating as ask`,
    );
    return { state: "ask" };
  }
  return { state: state as PermissionState, reason };
}

/**
 * Read and parse one config file. A missing file is fine (undefined); a file
 * that exists but cannot be used is BROKEN.
 */
function loadRawConfig(path: string): RawConfig {
  if (!existsSync(path)) return undefined;
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof raw !== "object" || raw === null || !("permission" in raw)) {
      warnConfig(path, 'config must be an object with a "permission" key; ignoring file');
      return BROKEN;
    }
    const r = raw as Record<string, unknown>;
    if (typeof r.permission !== "object" || r.permission === null) {
      warnConfig(path, '"permission" must be an object; ignoring file');
      return BROKEN;
    }
    return r as unknown as PermissionConfig;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnConfig(path, `failed to load (${message}); ignoring file`);
    return BROKEN;
  }
}

/**
 * True when a surface's value is a single verdict rather than a rule map —
 * for example "allow" or { "action": "deny" }. It stands for one rule:
 * { "*": value }.
 */
function isBareRuleValue(rules: SurfaceConfig): rules is PermissionValue {
  if (typeof rules === "string") return true;
  if (typeof rules !== "object" || rules === null || Array.isArray(rules)) return false;
  const keys = Object.keys(rules);
  return keys.length > 0 && keys.every((key) => key === "action" || key === "reason");
}

/**
 * Compile one surface's config into a rule list. A surface that is neither a
 * rule map nor a bare verdict becomes a single ask rule, so nothing slips
 * through just because its config was invalid.
 */
function flattenSurface(surface: string, rules: SurfaceConfig, source: string): SurfaceRules {
  if (isBareRuleValue(rules)) {
    const normalized = normalizeValue(rules, source, surface, "*");
    return {
      surface,
      rules: [{ pattern: compilePattern("*"), state: normalized.state, reason: normalized.reason }],
    };
  }
  if (typeof rules !== "object" || rules === null || Array.isArray(rules)) {
    warnConfig(
      source,
      `surface "${surface}": expected an object of rules, got ${typeof rules}; surface is ask-all until fixed`,
    );
    return {
      surface,
      rules: [{ pattern: compilePattern("*"), state: "ask", reason: undefined }],
    };
  }
  const flattened: SurfaceRules["rules"] = [];
  for (const [pattern, value] of Object.entries(rules)) {
    const compiled = compilePattern(pattern);
    const normalized = normalizeValue(value, source, surface, pattern);
    flattened.push({
      pattern: compiled,
      state: normalized.state,
      reason: normalized.reason,
    });
  }
  return { surface, rules: flattened };
}

/** Default ask-dialog timeout: 5 minutes. */
const DEFAULT_TIMEOUT_MS = 300_000;

export interface ResolvedConfig {
  authorizerChain: string[];
  surfaces: Map<string, SurfaceRules>;
  timeoutMs: number;
}

function mergeSurfaces(
  global: Record<string, SurfaceConfig>,
  project: Record<string, SurfaceConfig>,
  globalSource: string,
  projectSource: string,
): Map<string, SurfaceRules> {
  const result = new Map<string, SurfaceRules>();

  // Global rules first
  for (const [surface, rules] of Object.entries(global)) {
    result.set(surface, flattenSurface(surface, rules, globalSource));
  }

  // Project rules are appended, so they win when both match (last match wins)
  for (const [surface, rules] of Object.entries(project)) {
    const existing = result.get(surface);
    const flattened = flattenSurface(surface, rules, projectSource);
    if (existing) {
      existing.rules.push(...flattened.rules);
    } else {
      result.set(surface, flattened);
    }
  }

  return result;
}

/** Read the authorizer chain from the config, dropping anything that is not a name. */
function sanitizeChain(raw: unknown, source: string): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    warnConfig(source, "authorizerChain must be an array of names; ignoring");
    return [];
  }
  return raw.filter((entry): entry is string => {
    if (typeof entry === "string") return true;
    warnConfig(source, `authorizerChain: dropping non-string entry ${JSON.stringify(entry)}`);
    return false;
  });
}

/** Validate timeoutMs, warn and fall back to DEFAULT_TIMEOUT_MS on bad input. */
function sanitizeTimeoutMs(raw: unknown, source: string): number {
  if (raw === undefined) return DEFAULT_TIMEOUT_MS;
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && Number.isInteger(raw)) {
    return raw;
  }
  warnConfig(
    source,
    `timeoutMs must be a non-negative integer; using default ${DEFAULT_TIMEOUT_MS}`,
  );
  return DEFAULT_TIMEOUT_MS;
}

/**
 * Load the gate's config: the user's global permissions.json, plus the
 * project's .pi/permissions.json when the project is trusted.
 *
 * A broken global config means the base rules cannot be trusted, so the
 * gate asks for everything and ignores project rules entirely.
 */
export function loadConfig(
  cwd: string,
  isProjectTrusted: boolean,
  agentDir?: string,
): ResolvedConfig {
  const globalPath = join(agentDir ?? getAgentDir(), "permissions.json");
  const global = loadRawConfig(globalPath);

  if (global === BROKEN) {
    // The global rules are unusable, so project rules are ignored too: ask
    // for everything until the file is fixed.
    warnConfig(
      globalPath,
      "all tool calls will require confirmation until the config is fixed; project config ignored",
    );
    return {
      authorizerChain: [],
      timeoutMs: DEFAULT_TIMEOUT_MS,
      surfaces: mergeSurfaces(ASK_ALL_FLOOR, {}, globalPath, globalPath),
    };
  }

  let project: RawConfig;
  let projectPath = "";
  if (isProjectTrusted) {
    projectPath = join(cwd, CONFIG_DIR_NAME, "permissions.json");
    project = loadRawConfig(projectPath);
  } else {
    project = undefined;
  }
  if (project === BROKEN) {
    warnConfig(projectPath, "project config is broken; ignoring project rules");
  }

  const projectPermission = project !== undefined && project !== BROKEN ? project.permission : {};

  const authorizerChain =
    project !== undefined && project !== BROKEN && project.authorizerChain !== undefined
      ? sanitizeChain(project.authorizerChain, projectPath)
      : sanitizeChain(global?.authorizerChain, globalPath);

  const timeoutMs =
    project !== undefined && project !== BROKEN && project.timeoutMs !== undefined
      ? sanitizeTimeoutMs(project.timeoutMs, projectPath)
      : sanitizeTimeoutMs(global?.timeoutMs, globalPath);

  return {
    authorizerChain,
    timeoutMs,
    surfaces: mergeSurfaces(global?.permission ?? {}, projectPermission, globalPath, projectPath),
  };
}
