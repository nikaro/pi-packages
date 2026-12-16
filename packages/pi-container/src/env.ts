import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { ContainerFileConfig } from "./config.ts";

/**
 * Host environment variable names forwarded into bash commands. Default-deny:
 * pi's own markers (PI_*, AI_AGENT) always cross, plus the names listed in
 * container.json "env" / PI_CONTAINER_ENV. Everything else — provider keys,
 * direnv and gopass exports, agent sockets — stays on the host. PATH, HOME
 * and TMPDIR come from the image: host paths do not exist inside the
 * container, and the exec runs through `sh -lc`, which derives PATH from the
 * container profile.
 */
export function resolveForwardedEnv(env: NodeJS.ProcessEnv, config: ContainerFileConfig): string[] {
  const fromEnv = env.PI_CONTAINER_ENV?.trim();
  const raw = fromEnv ? fromEnv.split(",") : (config.env ?? []);
  return raw
    .filter((entry): entry is string => typeof entry === "string" && !!entry.trim())
    .map((entry) => entry.trim());
}

/**
 * Guest env for an exec, limited to the forwarded names. PATH is never
 * forwarded: the image's PATH must win (host paths like /opt/homebrew/bin do
 * not exist in the sandbox), so the exec command runs through `sh -lc` or
 * `bash -lc`, which re-derives PATH from the image profile.
 */
export function forwardedEnvValues(
  env: NodeJS.ProcessEnv | undefined,
  forwardedNames: string[],
): Record<string, string> {
  if (!env) return {};
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string") continue;
    if (key.startsWith("PI_") || key === "AI_AGENT" || forwardedNames.includes(key)) {
      values[key] = value;
    }
  }
  return values;
}

/**
 * Image override for the built-in default Smolfile: PI_CONTAINER_IMAGE wins
 * over the "image" key in container.json (project over global); undefined
 * when neither is set, so the default declaration's own image runs. Ignored
 * entirely when an explicit Smolfile is configured.
 */
export function resolveImageOverride(
  env: NodeJS.ProcessEnv,
  config: ContainerFileConfig,
): string | undefined {
  return env.PI_CONTAINER_IMAGE?.trim() || config.image?.trim() || undefined;
}

/**
 * Extra bind mounts in runtime `-v` syntax (host:guest[:opts]). The
 * PI_CONTAINER_MOUNTS env var (comma-separated) wins over the "mounts"
 * array in container.json; blank entries are dropped.
 */
export function resolveMounts(env: NodeJS.ProcessEnv, config: ContainerFileConfig): string[] {
  const fromEnv = env.PI_CONTAINER_MOUNTS?.trim();
  const raw = fromEnv ? fromEnv.split(",") : (config.mounts ?? []);
  return raw
    .filter((entry): entry is string => typeof entry === "string" && !!entry.trim())
    .map((entry) => entry.trim());
}

/**
 * Smolfile selector: PI_CONTAINER_SMOLFILE wins over the "smolfile" key in
 * container.json (project over global); a relative path resolves against the
 * workspace. Undefined when neither is set — the machine is then declared by
 * the built-in default Smolfile, with resolveImageOverride swapping its image.
 */
export function resolveSmolfile(
  env: NodeJS.ProcessEnv,
  config: ContainerFileConfig,
  cwd: string,
): string | undefined {
  const fromEnv = env.PI_CONTAINER_SMOLFILE?.trim();
  const value = fromEnv || config.smolfile?.trim();
  if (!value) return undefined;
  return isAbsolute(value) ? value : join(cwd, value);
}

/**
 * Read-only bind mount of the host temp directory at the same guest path.
 * pi saves the full output of truncated tool results under the host's
 * os.tmpdir(), and the container-backed tools must be able to read those
 * paths. /tmp is skipped: mounting the host's /tmp read-only would shadow
 * the container's own writable temp dir.
 */
export function tmpDirMount(hostTmpDir = tmpdir()): string | undefined {
  return hostTmpDir === "/tmp" ? undefined : `${hostTmpDir}:${hostTmpDir}:ro`;
}

const OFF_VALUES = new Set(["false", "0", "off"]);

/**
 * Whether the container shadows the workspace's node_modules with a tmpfs. A
 * single node_modules tree can only hold one platform's native binaries, so
 * host and container pnpm installs must never write the same tree — whichever
 * installed last would leave the other side with unusable binaries. JS
 * projects (package.json or node_modules at the workspace root) therefore get
 * the shadow by default; "nodeModules": false in container.json or
 * PI_CONTAINER_NODE_MODULES=off shares one install between host and container
 * instead, and an explicit true/1/on forces the shadow in every project.
 */
export function resolveNodeModulesShadow(
  env: NodeJS.ProcessEnv,
  config: ContainerFileConfig,
  cwd: string,
): boolean {
  const fromEnv = env.PI_CONTAINER_NODE_MODULES?.trim().toLowerCase();
  if (fromEnv) return !OFF_VALUES.has(fromEnv);
  const fromConfig = config.nodeModules;
  if (typeof fromConfig === "boolean") return fromConfig;
  if (typeof fromConfig === "string" && fromConfig.trim()) {
    return !OFF_VALUES.has(fromConfig.trim().toLowerCase());
  }
  return existsSync(join(cwd, "package.json")) || existsSync(join(cwd, "node_modules"));
}
