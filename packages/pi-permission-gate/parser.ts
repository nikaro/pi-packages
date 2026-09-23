/**
 * Parse a bash command string into segments for per-segment pattern matching.
 *
 * Splits on control operators: `&&`, `||`, `;`, `|`.
 * Respects single and double quotes.
 * For each segment, extract the command word (first whitespace-delimited token).
 */

export interface Segment {
  raw: string;
  commandWord: string;
}

function splitCommand(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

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

    if (!inSingle && !inDouble) {
      const rest = input.slice(i);
      if (rest.startsWith("&&")) {
        parts.push(current);
        current = "";
        i += 1;
        continue;
      }
      if (rest.startsWith("||")) {
        parts.push(current);
        current = "";
        i += 1;
        continue;
      }
      if (ch === ";" || ch === "|") {
        parts.push(current);
        current = "";
        continue;
      }
    }

    current += ch;
  }

  if (current.trim().length > 0) {
    parts.push(current);
  }

  return parts.map((p) => p.trim()).filter(Boolean);
}

function extractCommandWord(segment: string): string {
  // Naive: first non-whitespace token, stripping leading shell operators
  const trimmed = segment.trimStart();
  // if segment starts with a sub-shell $(...), just use $( as the word marker
  const end = trimmed.search(/\s/);
  return end === -1 ? trimmed : trimmed.slice(0, end);
}

export function parseCommand(input: string): Segment[] {
  const rawSegments = splitCommand(input);
  return rawSegments.map((raw) => ({
    raw,
    commandWord: extractCommandWord(raw),
  }));
}
