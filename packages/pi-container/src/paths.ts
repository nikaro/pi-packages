import path from "node:path";
import { realpathSync } from "node:fs";

export const GUEST_PACKAGE = "/pi/package";
export const GUEST_SKILLS = "/pi/skills";
function stripAtPrefix(value: string): string {
  return value.startsWith("@") ? value.slice(1) : value;
}

export function toPosix(value: string): string {
  return value.split(path.sep).join(path.posix.sep);
}

export function isInsideHostPath(root: string, value: string): boolean {
  const relativePath = path.relative(root, value);
  return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

export function hostPathToGuest(_localCwd: string, hostPath: string): string {
  return toPosix(hostPath);
}

export function toGuestPath(localCwd: string, inputPath: string): string {
  const trimmed = stripAtPrefix(inputPath.trim());
  if (!trimmed) return toPosix(localCwd);
  if (path.isAbsolute(trimmed)) {
    return toPosix(trimmed);
  }
  return path.posix.resolve(toPosix(localCwd), toPosix(trimmed));
}

/**
 * Normalizes a tool path argument for the container.
 *
 * The working directory is bind-mounted at the same absolute path inside the
 * container, so host paths and guest paths are identical. This only needs to
 * strip the leading `@` completion prefix and convert absolute workspace paths
 * to POSIX spelling; everything else passes through unchanged.
 */
export function toolPathToGuest(localCwd: string, inputPath: string): string {
  const trimmed = stripAtPrefix(inputPath.trim());
  if (path.isAbsolute(trimmed) && isInsideHostPath(localCwd, trimmed)) {
    return toPosix(trimmed);
  }
  return inputPath;
}

/**
 * Glob matcher for tool inputs (`find`'s pattern, `grep`'s glob filter),
 * matching container paths relative to the search root. `**` spans zero or
 * more directory segments, `*` and `?` stay within one segment, `[...]`
 * classes are supported; brace expansion is not (matching fd/ripgrep's
 * common subset without pulling in a dependency).
 */
export function globToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        while (pattern[i + 1] === "*") i++;
        if (pattern[i + 1] === "/") {
          i++;
          out += "(?:[^/]*/)*";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else if (char === "?") {
      out += "[^/]";
    } else if (char === "[") {
      const end = pattern.indexOf("]", i + 1);
      if (end === -1) {
        out += "\\[";
        continue;
      }
      let cls = pattern.slice(i + 1, end);
      i = end;
      if (cls.startsWith("!")) cls = `^${cls.slice(1)}`;
      out += `[${cls}]`;
    } else {
      out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^(?:${out})$`);
}

/**
 * Compile one glob into a predicate over paths relative to the search root,
 * mirroring pi's upstream find (fd) and grep (ripgrep --glob): a pattern
 * containing "/" is anchored to the search root — "src/*.ts" matches
 * "src/a.ts" but not "pkg/src/a.ts"; a "**" prefix followed by "/" opts
 * into any depth — a
 * pattern without "/" matches a single path segment ("*.ts" matches file
 * names at any depth, "*generated*" the "generated" directory and everything
 * under it), and a leading "./" is ignored. "!" negation belongs to the
 * ripgrep dialect only (fd has no negated patterns), so it is opt-in.
 */
export function compileToolGlob(
  pattern: string,
  allowNegation = false,
): (relativePath: string) => boolean {
  const negated = allowNegation && pattern.startsWith("!");
  const body = (negated ? pattern.slice(1) : pattern).replace(/^(?:\.\/)+/, "");
  const re = globToRegExp(body);
  const anchored = body.includes("/");
  const match = (relativePath: string) =>
    re.test(relativePath) ||
    (!anchored &&
      relativePath.split("/").some((segment) => segment.length > 0 && re.test(segment)));
  return negated ? (relativePath: string) => !match(relativePath) : match;
}

export function safeRealpath(value: string): string | undefined {
  try {
    return realpathSync(value);
  } catch {
    return undefined;
  }
}
