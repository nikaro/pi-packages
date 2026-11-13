import path from "node:path";
import { realpathSync } from "node:fs";

export const GUEST_WORKSPACE = "/workspace";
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

export function hostPathToGuest(localCwd: string, hostPath: string): string {
  const relativePath = path.relative(localCwd, hostPath);
  if (!isInsideHostPath(localCwd, hostPath)) return toPosix(hostPath);
  return relativePath ? path.posix.join(GUEST_WORKSPACE, toPosix(relativePath)) : GUEST_WORKSPACE;
}

export function toGuestPath(localCwd: string, inputPath: string): string {
  const trimmed = stripAtPrefix(inputPath.trim());
  if (!trimmed) return GUEST_WORKSPACE;
  if (path.isAbsolute(trimmed)) {
    if (isInsideHostPath(localCwd, trimmed)) return hostPathToGuest(localCwd, trimmed);
    return path.posix.resolve("/", toPosix(trimmed));
  }
  return path.posix.resolve(GUEST_WORKSPACE, toPosix(trimmed));
}

/**
 * Rewrite a tool path argument spelled as a host path into its guest spelling.
 * Mounted files have two spellings, and the host one (from MCP results, the
 * prompt's translation guidance, or absolute `@` completions) only exists on
 * the host — without this rewrite the container tools fail on the first
 * attempt and the model retries with the /workspace spelling. Spellings that
 * already resolve inside the container (relative, /workspace-absolute,
 * /pi/package, ...) pass through unchanged.
 */
export function toolPathToGuest(localCwd: string, inputPath: string): string {
  const trimmed = stripAtPrefix(inputPath.trim());
  if (path.isAbsolute(trimmed) && isInsideHostPath(localCwd, trimmed)) {
    return hostPathToGuest(localCwd, trimmed);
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
 * Apply one glob to a relative path. Mirrors fd/ripgrep (gitignore-style)
 * semantics: a pattern also matches at any depth ("*.ts" matches
 * "src/x.ts"), a pattern whose glob has no slash matches any single path
 * segment ("*generated*" matches the "generated" directory and, by
 * extension, everything under it), a "!" prefix inverts the match, and a
 * leading "./" is ignored ("./src/*.ts" matches "src/x.ts").
 */
export function matchesToolGlob(pattern: string, relativePath: string): boolean {
  const negated = pattern.startsWith("!");
  const body = (negated ? pattern.slice(1) : pattern).replace(/^\.\//, "");
  const re = globToRegExp(body);
  const anyDepth = relativePath.includes("/") ? globToRegExp(`**/${body}`) : null;
  const matched =
    re.test(relativePath) ||
    (anyDepth !== null && anyDepth.test(relativePath)) ||
    relativePath.split("/").some((segment) => segment.length > 0 && re.test(segment));
  return negated ? !matched : matched;
}

/**
 * Parse one line of `grep -HnI [-C]` output: `path:line:text` for matches,
 * `path-line-text` for context lines. The separator character doubles as the
 * match/context marker. Ambiguities (paths or content containing
 * `:<digits>:`) resolve to the first separator, which favors real paths.
 */
export function parseGrepOutputLine(line: string): {
  filePath: string;
  lineNumber: number;
  text: string;
  isContext: boolean;
} | null {
  const match = /^(.*?)([:-])(\d+)\2(.*)$/.exec(line);
  if (!match) return null;
  return {
    filePath: match[1],
    lineNumber: Number(match[3]),
    text: match[4],
    isContext: match[2] === "-",
  };
}

export function safeRealpath(value: string): string | undefined {
  try {
    return realpathSync(value);
  } catch {
    return undefined;
  }
}
