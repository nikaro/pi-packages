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
 * Heredoc bodies are data, not commands: the scanner skips each body up to
 * its delimiter instead of splitting it into segments. An unquoted delimiter
 * still expands substitutions in the body, so those are collected like any
 * other. When the delimiter itself is computed (e.g. `<<$VAR`), the body
 * cannot be located: the construct is listed in `unresolved` and the body is
 * scanned as commands, which can only over-report, never miss one. Bodies
 * that run past the end of a substitution region are likewise unresolved,
 * because bash feeds them lines the scanner never sees. The caller must ask
 * the user whenever `unresolved` is not empty — never treat such a command
 * as allowed, because the segment list may miss commands that bash would run.
 */

export interface Segment {
  /** The command text, without the separator around it. */
  raw: string;
  /** The first word: usually the program being run. */
  commandWord: string;
}

export interface ParsedCommand {
  segments: Segment[];
  /** Things the scanner could not safely classify: computed heredoc delimiters, unclosed regions. */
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
 * Collect the command substitutions (`$(...)`, backticks) in
 * `text[start, end)` and add their contents to `regions`. Used inside
 * `$(( ))` arithmetic, which is otherwise atomic but still runs these.
 */
function collectSubstitutionOpeners(
  text: string,
  start: number,
  end: number,
  regions: string[],
): void {
  let j = start;
  while (j < end) {
    const ch = text[j];
    if (ch === "$" && text.startsWith("$(", j)) {
      const innerEnd = findRegionEnd(text, j + 2, "paren", 1);
      if (innerEnd === null || innerEnd >= end) break;
      regions.push(text.slice(j + 2, innerEnd));
      j = innerEnd + 1;
      continue;
    }
    if (ch === "`") {
      const innerEnd = findRegionEnd(text, j + 1, "backtick", 0);
      if (innerEnd === null || innerEnd >= end) break;
      regions.push(text.slice(j + 1, innerEnd));
      j = innerEnd + 1;
      continue;
    }
    j++;
  }
}

/**
 * A heredoc redirection waiting for its body. The body starts after the
 * next unquoted newline and ends at the line equal to `text` (leading tabs
 * stripped first when `stripTabs`). A word quoted in any way — `'EOF'`,
 * `"EOF"`, `\EOF` — makes the body literal, so its substitutions never run.
 */
interface HeredocDelimiter {
  text: string;
  quoted: boolean;
  stripTabs: boolean;
  /** Index just past the delimiter word in the input. */
  next: number;
}

/**
 * Parse the delimiter word of a `<<` redirection, which starts at `pos`
 * (just after the `<<`). Returns null for a delimiter the scanner cannot
 * know in advance: computed by expansion (`<<$VAR`, `` <<`cmd` ``), a
 * broken word, or no word at all.
 */
function parseHeredocDelimiter(input: string, pos: number): HeredocDelimiter | null {
  let stripTabs = false;
  if (input[pos] === "-") {
    stripTabs = true;
    pos++;
  }
  while (input[pos] === " " || input[pos] === "\t") pos++;
  let text = "";
  let quoted = false;
  while (pos < input.length) {
    const ch = input[pos];
    if (ch === "'") {
      const end = input.indexOf("'", pos + 1);
      if (end === -1) return null;
      quoted = true;
      text += input.slice(pos + 1, end);
      pos = end + 1;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      pos++;
      while (pos < input.length && input[pos] !== '"') {
        // Inside double quotes a backslash only escapes the quote specials;
        // anything else keeps both characters.
        if (input[pos] === "\\" && pos + 1 < input.length && '\\"$`'.includes(input[pos + 1])) {
          text += input[pos + 1];
          pos += 2;
        } else {
          text += input[pos];
          pos++;
        }
      }
      if (pos >= input.length) return null;
      pos++;
      continue;
    }
    if (ch === "\\") {
      if (pos + 1 >= input.length) return null;
      quoted = true;
      text += input[pos + 1];
      pos += 2;
      continue;
    }
    // A delimiter computed by expansion cannot be known in advance.
    if (ch === "$" || ch === "`") return null;
    if (ch === " " || ch === "\t" || ch === "\n" || "&;|<>()".includes(ch)) break;
    text += ch;
    pos++;
  }
  if (!text) return null;
  return { text, quoted, stripTabs, next: pos };
}

/**
 * Read over the body of one heredoc, which starts at `start`. The body ends
 * at the line equal to the delimiter (after tab stripping for `<<-`); when
 * the input ends first, bash uses what it read, so the rest is all body and
 * `terminated` comes back false.
 */
function skipHeredocBody(
  input: string,
  start: number,
  h: HeredocDelimiter,
): { text: string; next: number; terminated: boolean } {
  let lineStart = start;
  while (lineStart < input.length) {
    const nl = input.indexOf("\n", lineStart);
    const lineEnd = nl === -1 ? input.length : nl;
    let line = input.slice(lineStart, lineEnd);
    if (h.stripTabs) line = line.replace(/^\t+/, "");
    if (line === h.text) {
      return {
        text: input.slice(start, lineStart),
        next: nl === -1 ? input.length : nl + 1,
        terminated: true,
      };
    }
    lineStart = lineEnd + 1;
  }
  return { text: input.slice(start), next: input.length, terminated: false };
}

/**
 * Collect the substitutions an unquoted heredoc body runs when it is
 * consumed: `$((...))`, `$(...)`, and backticks. Quotes are data here, and
 * the body is never split at separators — only its substitutions are
 * checked.
 */
function collectBodyRegions(body: string, regions: string[], unresolved: string[]): void {
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "$" && body.startsWith("$((", i)) {
      const end = findRegionEnd(body, i + 3, "paren", 2);
      if (end === null) {
        unresolved.push("unterminated $(( ))");
        return;
      }
      collectSubstitutionOpeners(body, i + 3, end, regions);
      i = end + 1;
      continue;
    }
    if (ch === "$" && body.startsWith("$(", i)) {
      const end = findRegionEnd(body, i + 2, "paren", 1);
      if (end === null) {
        unresolved.push("unterminated $( )");
        return;
      }
      regions.push(body.slice(i + 2, end));
      i = end + 1;
      continue;
    }
    if (ch === "`") {
      const end = findRegionEnd(body, i + 1, "backtick", 0);
      if (end === null) {
        unresolved.push("unterminated backtick");
        return;
      }
      regions.push(body.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    i++;
  }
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
  // Heredoc redirections seen so far, whose bodies start at the next
  // unquoted newline
  const pending: HeredocDelimiter[] = [];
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
      collectSubstitutionOpeners(input, i + 3, end, regions);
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
      const delimiter = parseHeredocDelimiter(input, i + 2);
      if (!delimiter) {
        // The delimiter is computed or malformed, so the body cannot be
        // located: report it and keep scanning the body as commands, which
        // can only over-report, never miss one.
        unresolved.push("heredoc");
        current += "<<";
        i += 1;
        continue;
      }
      current += input.slice(i, delimiter.next);
      i = delimiter.next - 1;
      pending.push(delimiter);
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
        if (ch === "\n" && pending.length > 0) {
          // The bodies of the heredocs on the finished line start here, in
          // redirection order: skip each up to its delimiter. The body is
          // data, though an unquoted delimiter still expands the
          // substitutions inside it.
          let pos = i + 1;
          for (const h of pending) {
            const body = skipHeredocBody(input, pos, h);
            pos = body.next;
            if (!h.quoted) collectBodyRegions(body.text, regions, unresolved);
            if (!body.terminated && depth > 0) {
              // The body runs past the substitution this level is inside:
              // bash feeds it lines the scanner never sees.
              unresolved.push("unterminated heredoc in substitution");
            }
          }
          pending.length = 0;
          i = pos - 1;
        }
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

  if (pending.length > 0 && depth > 0) {
    // A heredoc opened inside a substitution whose body starts after the
    // substitution ends: bash reads body lines the scanner never sees.
    unresolved.push("unterminated heredoc in substitution");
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
