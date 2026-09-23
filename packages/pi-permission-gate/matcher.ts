/**
 * Compile a glob/literal pattern into a testable matcher.
 *
 * Supports:
 *   - glob: `*` (any chars) and `?` (one char)
 *   - literal: exact match or prefix match (pattern followed by space or end)
 */

export interface CompiledPattern {
  raw: string;
  regex: RegExp | null; // null for simple literal
  literal: string | null; // set when regex is null
}

function globToRegex(glob: string): RegExp {
  // Trailing " *" → make the space optional so "docker ps *" matches
  // both "docker ps" and "docker ps -a".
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
  // Literal: exact match, or pattern is a prefix followed by a space
  const lit = pattern.literal;
  if (lit === undefined) return false;
  return value === lit || value.startsWith(`${lit} `);
}
