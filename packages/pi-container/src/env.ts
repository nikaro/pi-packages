import { createHash } from "node:crypto";
import path from "node:path";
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
 * "containerImage" setting in settings.json; otherwise the default applies.
 */
export function resolveImage(env: NodeJS.ProcessEnv, settings: Record<string, unknown>): string {
  const fromEnv = env.PI_CONTAINER_IMAGE?.trim();
  if (fromEnv) return fromEnv;
  const fromSettings = settings.containerImage;
  return typeof fromSettings === "string" && fromSettings.trim()
    ? fromSettings.trim()
    : DEFAULT_IMAGE;
}

/**
 * Extra bind mounts in runtime `-v` syntax (host:guest[:opts]). The
 * PI_CONTAINER_MOUNTS env var (comma-separated) wins over the
 * "containerMounts" setting (string array); blank entries are dropped.
 */
export function resolveMounts(env: NodeJS.ProcessEnv, settings: Record<string, unknown>): string[] {
  const fromEnv = env.PI_CONTAINER_MOUNTS?.trim();
  const raw = fromEnv
    ? fromEnv.split(",")
    : Array.isArray(settings.containerMounts)
      ? settings.containerMounts
      : [];
  return raw
    .filter((entry): entry is string => typeof entry === "string" && !!entry.trim())
    .map((entry) => entry.trim());
}

const OFF_VALUES = new Set(["false", "0", "off"]);

/**
 * Whether the container shadows the workspace's node_modules. On by default:
 * a single node_modules tree can only hold one platform's native binaries, so
 * host and container pnpm installs must never write the same tree — whichever
 * installed last would leave the other side with unusable binaries. Set the
 * "containerNodeModules" setting or PI_CONTAINER_NODE_MODULES to false/0/off
 * to share one install instead.
 */
export function resolveNodeModulesShadow(
  env: NodeJS.ProcessEnv,
  settings: Record<string, unknown>,
): boolean {
  const fromEnv = env.PI_CONTAINER_NODE_MODULES?.trim().toLowerCase();
  if (fromEnv) return !OFF_VALUES.has(fromEnv);
  const fromSettings = settings.containerNodeModules;
  if (typeof fromSettings === "boolean") return fromSettings;
  if (typeof fromSettings === "string" && fromSettings.trim()) {
    return !OFF_VALUES.has(fromSettings.trim().toLowerCase());
  }
  return true;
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
