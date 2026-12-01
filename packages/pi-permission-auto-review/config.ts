/**
 * Load the auto-review config files.
 *
 * Two files feed one resolved config: the user's global
 * <agentDir>/auto-review.json and an optional project config in
 * <project>/.pi/auto-review.json (only when the project is trusted). The
 * project file overrides the global one key by key; anything unset falls
 * back to reviewing with the model Pi is running. PI_AUTO_REVIEW_MODELS
 * (comma-separated) wins over both files.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";

/** File-level config: any subset of the keys, validated on load. */
export interface AutoReviewFileConfig {
  models?: string[];
  /** Review timeout in seconds. */
  timeout?: number;
}

function warn(source: string, message: string): void {
  console.error(`[auto-review] ${source}: ${message}`);
}

/** Read one JSON file into a partial config, dropping invalid values. */
function loadFileConfig(path: string): AutoReviewFileConfig {
  if (!existsSync(path)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    warn(
      path,
      `invalid JSON (${error instanceof Error ? error.message : String(error)}); ignoring file`,
    );
    return {};
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    warn(path, "config must be an object; ignoring file");
    return {};
  }
  const r = raw as Record<string, unknown>;
  const config: AutoReviewFileConfig = {};
  if (Array.isArray(r.models)) {
    config.models = r.models.filter(
      (entry): entry is string => typeof entry === "string" && !!entry.trim(),
    );
  } else if (r.models !== undefined) {
    warn(path, `"models" must be an array of strings; ignoring`);
  }
  if (typeof r.timeout === "number" && Number.isInteger(r.timeout) && r.timeout >= 0) {
    config.timeout = r.timeout;
  } else if (r.timeout !== undefined) {
    warn(path, `"timeout" must be a non-negative integer; ignoring`);
  }
  return config;
}

/**
 * Merge the global and project configs. The project file wins on every key
 * it sets; the result is passed to the model resolvers, which layer the env
 * var on top and fall back to the session model for anything still unset.
 */
export function loadAutoReviewConfig(
  cwd: string,
  isProjectTrusted: boolean,
  agentDir?: string,
): AutoReviewFileConfig {
  const global = loadFileConfig(join(agentDir ?? getAgentDir(), "auto-review.json"));
  const project = isProjectTrusted
    ? loadFileConfig(join(cwd, CONFIG_DIR_NAME, "auto-review.json"))
    : {};
  return { ...global, ...project };
}

/**
 * Model references to review with, in order: the PI_AUTO_REVIEW_MODELS env
 * var (comma-separated) wins over the "models" array in auto-review.json;
 * blank entries are dropped.
 */
export function resolveModelRefs(env: NodeJS.ProcessEnv, config: AutoReviewFileConfig): string[] {
  const fromEnv = env.PI_AUTO_REVIEW_MODELS?.trim();
  const raw = fromEnv ? fromEnv.split(",") : (config.models ?? []);
  return raw
    .filter((entry): entry is string => typeof entry === "string" && !!entry.trim())
    .map((entry) => entry.trim());
}

/**
 * Review timeout in milliseconds. The config and the PI_AUTO_REVIEW_TIMEOUT
 * env var speak seconds; the env var wins, an invalid env value falls through
 * to the config, and undefined means the caller's built-in default applies.
 */
export function resolveTimeoutMs(
  env: NodeJS.ProcessEnv,
  config: AutoReviewFileConfig,
): number | undefined {
  const fromEnv = env.PI_AUTO_REVIEW_TIMEOUT?.trim();
  if (fromEnv) {
    const seconds = Number.parseInt(fromEnv, 10);
    if (Number.isInteger(seconds) && seconds >= 0) return seconds * 1000;
  }
  return config.timeout === undefined ? undefined : config.timeout * 1000;
}
