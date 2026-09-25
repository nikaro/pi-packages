/**
 * Parse a bash command string into segments for per-segment pattern matching.
 *
 * Splits on control operators: `&&`, `||`, `;`, `|`, `|&`, a single `&` (background),
 * and unquoted newlines. Respects single and double quotes; an unquoted backslash
 * escapes the next character, so `\;` or a line continuation never splits.
 *
 * Command substitution `$(...)`, backticks, and process substitution `<(...)`/`>(...)`
 * are atomic within their segment — their content is a command list that is parsed
 * recursively and whose segments are included in the output, so nested commands are
 * evaluated too. `$((...))` arithmetic is recursed into when it contains command
 * substitutions, since bash evaluates `$(...)` inside arithmetic expressions.
 * Constructs the scanner cannot delimit (unbalanced regions, nesting beyond
 * `MAX_DEPTH`) and heredocs (`<<`, whose body is data, not a command list) are
 * reported in `unresolved`: callers must treat such commands as unclassifiable
 * and never derive an allow verdict from them.
 *
 * For each segment, extract the command word (first whitespace-delimited token).
 */

export interface Segment {
  raw: string;
  commandWord: string;
}

export interface ParsedCommand {
  segments: Segment[];
  unresolved: string[];
}

/** Substitution nesting beyond this depth is reported unresolved instead of parsed. */
const MAX_DEPTH = 8;

/**
 * Find the index of the character closing a substitution region, honoring quotes
 * and backslash escapes. Paren regions close at the `)` balancing `depth`; backtick
 * regions close at the next unescaped backtick. Quoted characters never delimit.
 * Returns null when the region is unterminated.
 */
function findRegionEnd(
  input: string,
  start: number,
  mode: "paren" | "backtick",
  depth: number,
): number | null {
  let inSingle = false;
  let inDouble = false;
  for (let i = start; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle) continue;
    if (ch === "\\") {
      i++; // escaped character, inert for delimiting
      continue;
    }
    if (inDouble) continue;
    if (mode === "backtick") {
      if (ch === "`") return i;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return null;
}

/**
 * Split `input` at one nesting level, pushing trimmed raw segments into `out`.
 * Separators inside a substitution region never split at this level; the region
 * text is kept verbatim in the outer segment while its content recurses, so the
 * caller sees one flat segment list covering everything bash would execute.
 */
function isEscaped(input: string, pos: number): boolean {
  let count = 0;
  for (let j = pos - 1; j >= 0 && input[j] === "\\"; j--) count++;
  return count % 2 === 1;
}

function collectSegments(input: string, depth: number, out: string[], unresolved: string[]): void {
  if (depth > MAX_DEPTH) {
    unresolved.push("max substitution depth");
    const t = input.trim();
    if (t) out.push(t);
    return;
  }

  let current = "";
  let inSingle = false;
  let inDouble = false;
  // Region contents recurse only after this level is fully split, so inner
  // segments are emitted after the outer segment that contains them.
  const regions: string[] = [];
  const push = () => {
    const t = current.trim();
    if (t) out.push(t);
    current = "";
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const rest = input.slice(i);

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (inSingle) {
      current += ch;
      continue;
    }

    const unquoted = !inSingle && !inDouble;
    // Substitution still executes inside double quotes.
    const subActive = unquoted || inDouble;

    // ANSI-C quoting: $'...' treats \' as an escaped quote, so we must
    // scan to the matching unescaped ' rather than let the quote tracker
    // toggle on every ' character.
    if (unquoted && ch === "$" && rest.startsWith("$'")) {
      let j = i + 2;
      const end = input.length;
      while (j < end) {
        if (input[j] === "\\" && j + 1 < end) {
          j += 2;
        } else if (input[j] === "'") {
          break;
        } else {
          j++;
        }
      }
      if (j === end) {
        unresolved.push("unterminated $'...'");
        push();
        return;
      }
      current += input.slice(i, j + 1);
      i = j;
      continue;
    }

    if (subActive && ch === "\\") {
      // Escaped character: never a region start or separator, keep verbatim.
      current += ch;
      if (i + 1 < input.length) current += input[++i];
      continue;
    }

    if (subActive && ch === "$" && rest.startsWith("$((")) {
      // Arithmetic expansion can contain command substitutions; recurse into it.
      const end = findRegionEnd(input, i + 3, "paren", 2);
      if (end === null) {
        unresolved.push("unterminated $(( ))");
        push();
        return;
      }
      current += input.slice(i, end + 1);
      const inner = input.slice(i + 3, end);
      let j = 0;
      while (j < inner.length) {
        const slice = inner.slice(j);
        if (slice.startsWith("$(") || slice.startsWith("`")) {
          const isParen = slice.startsWith("$(");
          const kind = isParen ? "paren" : "backtick";
          const startOffset = isParen ? j + 2 : j + 1;
          const initialDepth = isParen ? 1 : 0;
          const innerEnd = findRegionEnd(inner, startOffset, kind, initialDepth);
          if (innerEnd === null) break;
          regions.push(inner.slice(startOffset, innerEnd));
          j = innerEnd + 1;
        } else {
          j++;
        }
      }
      i = end;
      continue;
    }
    if (subActive && ch === "$" && rest.startsWith("$(")) {
      const end = findRegionEnd(input, i + 2, "paren", 1);
      if (end === null) {
        unresolved.push("unterminated $( )");
        push();
        return;
      }
      current += input.slice(i, end + 1);
      regions.push(input.slice(i + 2, end));
      i = end;
      continue;
    }
    if (subActive && ch === "`") {
      const end = findRegionEnd(input, i + 1, "backtick", 0);
      if (end === null) {
        unresolved.push("unterminated backtick");
        push();
        return;
      }
      current += input.slice(i, end + 1);
      regions.push(input.slice(i + 1, end));
      i = end;
      continue;
    }

    if (unquoted && (rest.startsWith("<(") || rest.startsWith(">("))) {
      const end = findRegionEnd(input, i + 2, "paren", 1);
      if (end === null) {
        unresolved.push("unterminated process substitution");
        push();
        return;
      }
      current += input.slice(i, end + 1);
      regions.push(input.slice(i + 2, end));
      i = end;
      continue;
    }

    if (unquoted && ch === "<" && rest.startsWith("<<")) {
      if (rest.startsWith("<<<")) {
        // Herestring: a single word, no splitting implications.
        current += "<<<";
        i += 2;
        continue;
      }
      // Heredoc body is data (expanded for unquoted delimiters), not a command
      // list: unclassifiable, reported to the caller.
      unresolved.push("heredoc");
      current += "<<";
      i += 1;
      continue;
    }

    if (unquoted) {
      if (rest.startsWith("&&")) {
        push();
        i += 1;
        continue;
      }
      if (rest.startsWith("||")) {
        push();
        i += 1;
        continue;
      }
      if (ch === "|") {
        push();
        if (rest.startsWith("|&")) i += 1; // `|&` is one operator
        continue;
      }
      if (ch === ";" || ch === "\n") {
        push();
        continue;
      }
      if (ch === "&") {
        // Background separator, unless part of a redirection (&> >& <&).
        const prev = i > 0 ? input[i - 1] : "";
        const isRedirect =
          rest.startsWith("&>") ||
          (prev === ">" && !isEscaped(input, i - 1)) ||
          (prev === "<" && !isEscaped(input, i - 1));
        if (!isRedirect) {
          push();
          continue;
        }
      }
    }

    current += ch;
  }

  push();
  for (const region of regions) {
    collectSegments(region, depth + 1, out, unresolved);
  }
}

function extractCommandWord(segment: string): string {
  // Naive: first non-whitespace token, stripping leading shell operators
  const trimmed = segment.trimStart();
  // if segment starts with a sub-shell $(...), just use $( as the word marker
  const end = trimmed.search(/\s/);
  return end === -1 ? trimmed : trimmed.slice(0, end);
}

export function parseCommand(input: string): ParsedCommand {
  const raws: string[] = [];
  const unresolved: string[] = [];
  collectSegments(input, 0, raws, unresolved);
  return {
    segments: raws.map((raw) => ({
      raw,
      commandWord: extractCommandWord(raw),
    })),
    unresolved,
  };
}
