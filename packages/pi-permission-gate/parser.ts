/**
 * Split a bash command into the list of commands it would run.
 *
 * "git status && git diff" becomes two segments, one per command. Splitting
 * happens on && || ; | |& a single & (background), and unquoted newlines.
 * Quotes and backslash escapes are respected, so quoted separators and
 * line continuations never split.
 *
 * Commands inside $(...), backticks, and <(...) / >(...) run too, so their
 * content is split as well and included in the result: "echo $(rm -rf /)"
 * yields both "echo $(rm -rf /)" and "rm -rf /".
 *
 * Some commands cannot be split safely: heredocs (their body is data, not
 * commands) and regions that never close or nest too deeply. These are
 * listed in `unresolved` instead. The caller must ask the user whenever
 * that list is not empty — never treat such a command as allowed, because
 * the segment list may miss commands that bash would run.
 */

export interface Segment {
  /** The command text, without the separator around it. */
  raw: string;
  /** The first word: usually the program being run. */
  commandWord: string;
}

export interface ParsedCommand {
  segments: Segment[];
  /** Things the scanner could not safely classify: heredocs, unclosed regions. */
  unresolved: string[];
}

/** Substitutions nested deeper than this are reported unresolved instead of split. */
const MAX_DEPTH = 8;

/**
 * Find the character that closes a substitution region, skipping quotes and
 * backslash escapes. A $(...) region closes at the ) matching its opening
 * depth; a backtick region at the next unescaped backtick. Returns null when
 * the region never closes.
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
      i++; // the escaped character cannot delimit anything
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
 * True when the character at `pos` has an odd number of backslashes in front
 * of it, that is, when it is itself escaped.
 */
function isEscaped(input: string, pos: number): boolean {
  let count = 0;
  for (let j = pos - 1; j >= 0 && input[j] === "\\"; j--) count++;
  return count % 2 === 1;
}

/**
 * Split `input` into command segments at one nesting level and add them to
 * `out`. Separators inside a substitution region never split at this level;
 * the region stays verbatim in its segment while its content is collected in
 * `regions` and split afterwards, so the caller ends up with one flat list
 * covering everything bash would run.
 */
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
  // Inner commands found in substitution regions, split after this level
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

    // In a $'...' string a backslash can escape a quote, so scan to the
    // closing quote instead of toggling the quote state on every '.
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
      // Escaped character: cannot start a region or separator, keep as is.
      current += ch;
      if (i + 1 < input.length) current += input[++i];
      continue;
    }

    if (subActive && ch === "$" && rest.startsWith("$((")) {
      // Arithmetic can contain command substitutions, which run too: collect
      // them so their content is split as well.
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
      // The body of a heredoc is data, not commands: the scanner cannot
      // classify it, so report it and let the caller ask.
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
        // A single & separates commands, unless it belongs to a redirection
        // like &> or >&, which sticks to the previous word.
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

/**
 * Take the first word of a segment. Not a full shell tokenizer — good enough
 * to name the program a rule has to match.
 */
function extractCommandWord(segment: string): string {
  const trimmed = segment.trimStart();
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
