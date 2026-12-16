import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";

/**
 * Load the container's JSON config files.
 *
 * Two files feed one resolved config: the user's global
 * <agentDir>/container.json and an optional project config in
 * <project>/.pi/container.json (only when the project is trusted). The
 * project file overrides the global one key by key; anything unset falls
 * back to the built-in defaults. PI_CONTAINER_* env vars are applied later
 * by the resolvers in env.ts/runtime.ts and win over both files.
 */

/** File-level config: any subset of the keys, validated on load. */
export interface ContainerFileConfig {
  /** Path to a Smolfile declaring the machine (image, resources, mounts, ...). */
  smolfile?: string;
  /** Bare OCI image, used when no Smolfile is configured. */
  image?: string;
  mounts?: string[];
  env?: string[];
  nodeModules?: unknown;
}

export function warn(source: string, message: string): void {
  console.error(`[pi-container] ${source}: ${message}`);
}

/** Read one JSON file into a partial config, dropping invalid values. */
function loadFileConfig(path: string): ContainerFileConfig {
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
  const config: ContainerFileConfig = {};
  if (r.runtime !== undefined) {
    warn(path, '"runtime" is no longer used; pi-container runs on smolvm only; ignoring');
  }
  if (typeof r.smolfile === "string" && r.smolfile.trim()) config.smolfile = r.smolfile.trim();
  else if (r.smolfile !== undefined) warn(path, `"smolfile" must be a non-empty string; ignoring`);
  if (typeof r.image === "string" && r.image.trim()) config.image = r.image.trim();
  else if (r.image !== undefined) warn(path, `"image" must be a non-empty string; ignoring`);
  if (Array.isArray(r.mounts)) {
    config.mounts = r.mounts.filter(
      (entry): entry is string => typeof entry === "string" && !!entry.trim(),
    );
  } else if (r.mounts !== undefined) {
    warn(path, `"mounts" must be an array of strings; ignoring`);
  }
  if (Array.isArray(r.env)) {
    config.env = r.env.filter(
      (entry): entry is string => typeof entry === "string" && !!entry.trim(),
    );
  } else if (r.env !== undefined) {
    warn(path, `"env" must be an array of strings; ignoring`);
  }
  if (r.nodeModules !== undefined) config.nodeModules = r.nodeModules;
  return config;
}

/**
 * Merge the global and project configs. The project file wins on every key
 * it sets; the result is passed to the resolvers in env.ts/runtime.ts, which
 * layer env vars on top and apply defaults for anything still unset.
 */
export function loadContainerConfig(
  cwd: string,
  isProjectTrusted: boolean,
  agentDir?: string,
): ContainerFileConfig {
  const global = loadFileConfig(join(agentDir ?? getAgentDir(), "container.json"));
  const project = isProjectTrusted
    ? loadFileConfig(join(cwd, CONFIG_DIR_NAME, "container.json"))
    : {};
  return { ...global, ...project };
}
