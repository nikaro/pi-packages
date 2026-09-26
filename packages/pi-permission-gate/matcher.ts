/**
 * Turn a rule pattern from the config file into something testable.
 *
 * A pattern is either:
 *   - a glob with `*` (any characters) and `?` (one character), or
 *   - a plain word, which matches itself or itself followed by arguments
 *     ("git status" also matches "git status --short")
 */

export interface CompiledPattern {
  raw: string;
  /** Set for glob patterns. */
  regex: RegExp | null;
  /** Set for plain words. */
  literal: string | null;
}

function globToRegex(glob: string): RegExp {
  // A trailing " *" also matches the bare command: "docker ps *" should
  // match both "docker ps" and "docker ps -a".
  const hasTrailingSpaceStar = glob.endsWith(" *");
  const src = hasTrailingSpaceStar ? glob.slice(0, -2) : glob;

  let out = "^";
  for (const ch of src) {
    switch (ch) {
      case "*":
        out += ".*";
        break;
      case "?":
        out += ".";
        break;
      default:
        out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  if (hasTrailingSpaceStar) {
    out += "(?: .*)?";
  }
  out += "$";
  return new RegExp(out);
}

export function compilePattern(raw: string): CompiledPattern {
  if (raw.includes("*") || raw.includes("?")) {
    return { raw, regex: globToRegex(raw), literal: null };
  }
  return { raw, regex: null, literal: raw };
}

export function matchPattern(pattern: CompiledPattern, value: string): boolean {
  if (pattern.regex) {
    return pattern.regex.test(value);
  }
  // Plain word: exact match, or the command plus arguments
  const lit = pattern.literal;
  if (lit === undefined) return false;
  return value === lit || value.startsWith(`${lit} `);
}
