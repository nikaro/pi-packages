import { createHash } from "node:crypto";
import path from "node:path";
import type { ContainerFileConfig } from "./config.ts";
import { safeRealpath } from "./paths.ts";

export const DEFAULT_IMAGE = "git.karolak.fr/nicolas/pi-packages:latest";
export const DEFAULT_RUNTIME = "container" as const;

/**
 * Env vars pinned to container paths. The host's TMPDIR/HOME (e.g.
 * /var/folders/... or /Users/... on macOS) do not exist inside the container
 * and break tools that honor them, so they are pinned to container-shaped
 * paths under the probed container home.
 */
const CONTAINER_ENV_DROP = new Set(["PATH", "SHELL", "PWD", "OLDPWD", "SHLVL"]);

export function sanitizeContainerEnv(
  env: NodeJS.ProcessEnv | undefined,
  guestHome = "/root",
): Record<string, string> | undefined {
  if (!env) return undefined;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string") continue;
    if (key === "TMPDIR") {
      result[key] = "/tmp";
    } else if (key === "HOME") {
      result[key] = guestHome;
    } else if (!CONTAINER_ENV_DROP.has(key) && !key.startsWith("XDG_")) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * `-e` flags for a host env. PATH is intentionally not forwarded: the image's
 * PATH must win (host paths like /opt/homebrew/bin do not exist in the
 * container), so the exec command runs through `sh -lc`, which re-derives
 * PATH from the container profile.
 */
export function containerEnvArgs(
  env: NodeJS.ProcessEnv | undefined,
  guestHome = "/root",
): string[] {
  const sanitized = sanitizeContainerEnv(env, guestHome);
  if (!sanitized) return [];
  return Object.entries(sanitized).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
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

const OFF_VALUES = new Set(["false", "0", "off"]);

/**
 * Whether the container shadows the workspace's node_modules. Off by default
 * so starting pi in a workspace leaves no stray directory behind; when
 * enabled, a single node_modules tree can only hold one platform's native
 * binaries, so host and container pnpm installs must never write the same
 * tree — whichever installed last would leave the other side with unusable
 * binaries. Enable with the "nodeModules" key in container.json or the
 * PI_CONTAINER_NODE_MODULES env var (true/1/on).
 */
export function resolveNodeModulesShadow(
  env: NodeJS.ProcessEnv,
  config: ContainerFileConfig,
): boolean {
  const fromEnv = env.PI_CONTAINER_NODE_MODULES?.trim().toLowerCase();
  if (fromEnv) return !OFF_VALUES.has(fromEnv);
  const fromConfig = config.nodeModules;
  if (typeof fromConfig === "boolean") return fromConfig;
  if (typeof fromConfig === "string" && fromConfig.trim()) {
    return !OFF_VALUES.has(fromConfig.trim().toLowerCase());
  }
  return false;
}

/**
 * Host directory backing the container's private node_modules, hashed per
 * workspace so each project keeps its own install and it survives container
 * restarts. Lives under the pi agent dir, outside the workspace mount, where
 * the host's pnpm never touches it.
 */
export function nodeModulesShadowHostPath(workspaceDir: string, agentDir: string): string {
  const workspaceReal = safeRealpath(workspaceDir) ?? workspaceDir;
  const hash = createHash("sha256").update(workspaceReal).digest("hex").slice(0, 12);
  return path.join(agentDir, "container", hash, "node_modules");
}
