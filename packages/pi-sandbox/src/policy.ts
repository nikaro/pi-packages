import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";

import type { FilesystemPathEntry } from "@anthropic-ai/sandbox-runtime";

/** Deny rules always win; a path must also be under an allow rule to be permitted. */
export function decideWritePolicy(
  path: string,
  allowWrite: FilesystemPathEntry[],
  denyWrite: FilesystemPathEntry[],
) {
  if (matchesPattern(path, denyWrite)) return "deny";
  if (allowWrite.length === 0 || !matchesPattern(path, allowWrite)) return "block";
  return "allow";
}

export function allowsAllDomains(allowedDomains: string[] | undefined): boolean {
  return allowedDomains?.includes("*") ?? false;
}

function expandPath(filePath: string): string {
  return resolve(filePath.replace(/^~(?=$|\/)/, homedir()));
}

export function canonicalizePath(filePath: string): string {
  const absolutePath = expandPath(filePath);
  try {
    return realpathSync.native(absolutePath);
  } catch {
    const tail: string[] = [];
    let probe = absolutePath;
    while (!existsSync(probe)) {
      const parent = dirname(probe);
      if (parent === probe) return absolutePath;
      tail.unshift(basename(probe));
      probe = parent;
    }
    try {
      return resolve(realpathSync.native(probe), ...tail);
    } catch {
      return absolutePath;
    }
  }
}

export function matchesPattern(filePath: string, patterns: FilesystemPathEntry[]): boolean {
  const absolutePath = canonicalizePath(filePath);
  return patterns.some((entry) => {
    const pattern = typeof entry === "string" ? entry : entry.path;
    // A `literal: true` entry names one concrete path, never a glob pattern.
    const isGlob = typeof entry === "string" && (pattern.includes("*") || pattern.includes("?"));
    const absolutePattern =
      typeof entry === "string" && pattern.includes("*")
        ? expandPath(pattern)
        : canonicalizePath(pattern);
    if (isGlob) {
      const escaped = absolutePattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*")
        .replace(/\?/g, ".");
      return new RegExp(`^${escaped}$`).test(absolutePath);
    }
    const separator = absolutePattern.endsWith("/") ? "" : "/";
    return absolutePath === absolutePattern || absolutePath.startsWith(absolutePattern + separator);
  });
}
