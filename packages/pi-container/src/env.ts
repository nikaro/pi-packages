import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContainerFileConfig } from "./config.ts";

export const DEFAULT_IMAGE = "git.karolak.fr/nicolas/pi-packages:2.12.2";
export const DEFAULT_RUNTIME = "container" as const;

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
 * `-e` flags for a host env, limited to the forwarded names. PATH is never
 * forwarded: the image's PATH must win (host paths like /opt/homebrew/bin do
 * not exist in the container), so the exec command runs through `sh -lc`,
 * which re-derives PATH from the container profile.
 */
export function containerEnvArgs(
  env: NodeJS.ProcessEnv | undefined,
  forwardedNames: string[],
): string[] {
  if (!env) return [];
  const args: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string") continue;
    if (key.startsWith("PI_") || key === "AI_AGENT" || forwardedNames.includes(key)) {
      args.push("-e", `${key}=${value}`);
    }
  }
  return args;
}

/**
 * Container image selector: the PI_CONTAINER_IMAGE env var wins over the
 * "image" key in container.json (project over global); otherwise the
 * default applies.
 */
export function resolveImage(env: NodeJS.ProcessEnv, config: ContainerFileConfig): string {
  const fromEnv = env.PI_CONTAINER_IMAGE?.trim();
  if (fromEnv) return fromEnv;
  return config.image?.trim() ? config.image.trim() : DEFAULT_IMAGE;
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
