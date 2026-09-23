import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import { type CompiledPattern, compilePattern } from "./matcher.ts";
import type {
  PermissionConfig,
  PermissionState,
  PermissionValue,
  ResolvedRule,
} from "./types.ts";

export interface SurfaceRules {
  surface: string;
  rules: {
    pattern: CompiledPattern;
    state: PermissionState;
    reason?: string;
  }[];
}

function normalizeValue(value: PermissionValue): ResolvedRule {
  if (typeof value === "string") {
    return { state: value, reason: undefined };
  }
  return { state: value.action, reason: value.reason };
}

function loadRawConfig(path: string): PermissionConfig | undefined {
  try {
    if (!existsSync(path)) return undefined;
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || !("permission" in raw))
      return undefined;
    const r = raw as Record<string, unknown>;
    if (typeof r.permission !== "object" || r.permission === null)
      return undefined;
    return r as unknown as PermissionConfig;
  } catch {
    return undefined;
  }
}

function flattenSurface(
  surface: string,
  rules: Record<string, PermissionValue>,
): SurfaceRules {
  const flattened: SurfaceRules["rules"] = [];
  for (const [pattern, value] of Object.entries(rules)) {
    const compiled = compilePattern(pattern);
    const normalized = normalizeValue(value);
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
  global: Record<string, Record<string, PermissionValue>>,
  project: Record<string, Record<string, PermissionValue>>,
): Map<string, SurfaceRules> {
  const result = new Map<string, SurfaceRules>();

  // Global first
  for (const [surface, rules] of Object.entries(global)) {
    result.set(surface, flattenSurface(surface, rules));
  }

  // Project overlays: concatenate rules so project rules win on last-match
  for (const [surface, rules] of Object.entries(project)) {
    const existing = result.get(surface);
    const flattened = flattenSurface(surface, rules);
    if (existing) {
      existing.rules.push(...flattened.rules);
    } else {
      result.set(surface, flattened);
    }
  }

  return result;
}

export function loadConfig(
  cwd: string,
  isProjectTrusted: boolean,
  agentDir?: string,
): ResolvedConfig {
  const globalPath = join(agentDir ?? getAgentDir(), "permissions.json");
  const global = loadRawConfig(globalPath);

  let project: PermissionConfig | undefined;
  if (isProjectTrusted) {
    const projectPath = join(cwd, CONFIG_DIR_NAME, "permissions.json");
    project = loadRawConfig(projectPath);
  }

  const globalPermission = global?.permission ?? {};
  const projectPermission = project?.permission ?? {};

  return {
    authorizerChain: project?.authorizerChain ?? global?.authorizerChain ?? [],
    surfaces: mergeSurfaces(globalPermission, projectPermission),
  };
}
