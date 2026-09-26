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

// Sentinel returned by loadRawConfig for a file that exists but cannot be
// used; callers degrade to the fail-safe (ask) instead of an empty config.
const BROKEN = Symbol("permission-gate-broken-config");
type RawConfig = PermissionConfig | typeof BROKEN | undefined;

// Broken global config: every surface asks. The path surfaces are listed
// explicitly so read/write/edit asks name the offending path — path tools
// consult the "*" catch-all only after the path surfaces resolve.
const ASK_ALL_FLOOR: Record<string, Record<string, PermissionValue>> = {
  "*": { "*": "ask" },
  path: { "*": "ask" },
  external_directory: { "*": "ask" },
  external_directory_read: { "*": "ask" },
};

function warnConfig(source: string, message: string): void {
  console.error(`[permission-gate] ${source}: ${message}`);
  // console.error is easy to miss in the TUI; warnings are the main info-log
  // signal for configs that silently degrade to ask
  logger.info("config warning:", `${source}: ${message}`);
}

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
 * A surface set to a bare rule value — `"allow"`, or `{ "action": "deny" }` —
 * is shorthand for a single catch-all rule: `{ "*": value }`. The README
 * example relies on this for `"*": "allow"` under `permission`.
 */
function isBareRuleValue(rules: SurfaceConfig): rules is PermissionValue {
  if (typeof rules === "string") return true;
  if (typeof rules !== "object" || rules === null || Array.isArray(rules)) return false;
  const keys = Object.keys(rules);
  return keys.length > 0 && keys.every((key) => key === "action" || key === "reason");
}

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

export interface ResolvedConfig {
  authorizerChain: string[];
  surfaces: Map<string, SurfaceRules>;
}

function mergeSurfaces(
  global: Record<string, SurfaceConfig>,
  project: Record<string, SurfaceConfig>,
  globalSource: string,
  projectSource: string,
): Map<string, SurfaceRules> {
  const result = new Map<string, SurfaceRules>();

  // Global first
  for (const [surface, rules] of Object.entries(global)) {
    result.set(surface, flattenSurface(surface, rules, globalSource));
  }

  // Project overlays: concatenate rules so project rules win on last-match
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

export function loadConfig(
  cwd: string,
  isProjectTrusted: boolean,
  agentDir?: string,
): ResolvedConfig {
  const globalPath = join(agentDir ?? getAgentDir(), "permissions.json");
  const global = loadRawConfig(globalPath);

  if (global === BROKEN) {
    // The base of the permission stack is unusable, so project rules must not
    // be in a position to allow: degrade to ask-everything until it is fixed.
    warnConfig(
      globalPath,
      "all tool calls will require confirmation until the config is fixed; project config ignored",
    );
    return {
      authorizerChain: [],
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

  return {
    authorizerChain,
    surfaces: mergeSurfaces(global?.permission ?? {}, projectPermission, globalPath, projectPath),
  };
}
