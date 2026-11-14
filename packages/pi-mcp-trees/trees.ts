/**
 * Server selection for `mcp-trees.json`: the servers of a directory tree that
 * apply to a working directory.
 *
 * The file maps directories to `mcpServers`-shaped objects and lives in the pi
 * agent directory:
 *
 * ```json
 * {
 *   "~/projects/work": {
 *     "mcp1": { "command": "npx", "args": ["-y", "mcp1"] }
 *   },
 *   "~/projects/work/group1": {
 *     "mcp3": { "url": "https://example.com/mcp" }
 *   },
 *   "~/projects/work/group2": {
 *     "mcp1": { "enabled": false }
 *   }
 * }
 * ```
 *
 * A directory's servers apply to every session run inside it, and definitions
 * from deeper directories win: a deeper entry replaces a shallower server of
 * the same name, or — when it has no `command`, `url`, or `type` — overrides
 * only `enabled`, `exposure`, and `toolExposure`, the same rule pi applies to
 * project `mcp.json` entries over user-level ones.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { McpServerConfig } from "@earendil-works/pi-coding-agent";

/** Fields a server entry may set when it overrides a shallower definition. */
const OVERRIDE_KEYS = ["enabled", "exposure", "toolExposure"];

export interface TreeSelection {
  /** Server name to config, deepest definition wins. */
  servers: Map<string, McpServerConfig>;
  /** Problems found in the file, without the file path (the caller adds it). */
  errors: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An override entry patches a shallower definition instead of replacing it. */
function isOverrideEntry(value: Record<string, unknown>): boolean {
  return !("command" in value) && !("url" in value) && !("type" in value);
}

/** Resolve `~`, make absolute, and follow symlinks so config paths match cwd. */
export function physicalPath(dir: string, home: string): string {
  const expanded = dir === "~" ? home : dir.startsWith(`~${sep}`) ? join(home, dir.slice(2)) : dir;
  const resolved = resolve(expanded);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/** Whether `cwd` is `dir` or somewhere below it, on path boundaries. */
export function contains(dir: string, cwd: string): boolean {
  return cwd === dir || cwd.startsWith(dir + sep);
}

export function selectTreeServers(raw: unknown, cwd: string, home = homedir()): TreeSelection {
  const errors: string[] = [];
  const servers = new Map<string, McpServerConfig>();
  if (!isRecord(raw)) {
    errors.push("expected an object mapping directories to MCP servers");
    return { servers, errors };
  }

  const physicalCwd = physicalPath(cwd, home);
  // Ancestor directories of the cwd, shallow first so deeper entries win.
  const matched: Array<{ depth: number; group: Record<string, unknown> }> = [];
  for (const [dir, group] of Object.entries(raw)) {
    if (dir.startsWith("$")) continue; // $schema and friends
    if (!isRecord(group)) {
      errors.push(`"${dir}": expected an object of MCP servers`);
      continue;
    }
    const physical = physicalPath(dir, home);
    if (contains(physical, physicalCwd)) {
      matched.push({ depth: physical.split(sep).length, group });
    }
  }
  matched.sort((a, b) => a.depth - b.depth);

  for (const { group } of matched) {
    for (const [name, value] of Object.entries(group)) {
      if (isRecord(value) && isOverrideEntry(value)) {
        const base = servers.get(name);
        if (!base) {
          errors.push(
            `server "${name}" needs "command" or "url", or a shallower directory defining it`,
          );
          continue;
        }
        const extra = Object.keys(value).filter((key) => !OVERRIDE_KEYS.includes(key));
        if (extra.length > 0) {
          errors.push(`server "${name}": an override can only set ${OVERRIDE_KEYS.join(", ")}`);
          continue;
        }
        servers.set(name, { ...base, ...value } as McpServerConfig);
      } else {
        servers.set(name, value as McpServerConfig);
      }
    }
  }
  return { servers, errors };
}
