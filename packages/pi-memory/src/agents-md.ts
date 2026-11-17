const HEADING_PATTERN = /^#{1,6}\s+(.*?)\s*$/;

/**
 * The `## Heading` lines of an AGENTS.md body, in document order. The agent
 * memory command shows them so the user can place rules by hand when no
 * model is available.
 */
export function agentsMdHeadings(content: string): string[] {
  const headings: string[] = [];
  for (const line of content.split("\n")) {
    const match = HEADING_PATTERN.exec(line);
    if (match) headings.push(match[1]);
  }
  return headings;
}

function isHeadingLine(line: string): boolean {
  return HEADING_PATTERN.test(line);
}

function sectionEnd(lines: string[], headingIndex: number): number {
  for (let i = headingIndex + 1; i < lines.length; i++) {
    if (isHeadingLine(lines[i])) return i;
  }
  return lines.length;
}

function appendLines(lines: string[], newLines: string[]): string[] {
  // Trim trailing blank lines, then re-add exactly one separator.
  while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
  return lines.length > 0 ? [...lines, "", ...newLines] : [...newLines];
}

/**
 * Insert rule lines into AGENTS.md content without touching anything else.
 *
 * With a heading, the lines land at the end of that heading's section (an
 * unknown heading is appended as a new section at the end). With `null`,
 * the lines land at the end of the file. Blank-line separation is
 * normalized around the insertion; the rest of the document is preserved
 * byte for byte.
 */
export function insertIntoAgentsMd(
  content: string,
  ruleLines: string[],
  heading: string | null,
): string {
  const lines = content === "" ? [] : content.replace(/\n+$/, "").split("\n");

  if (heading !== null) {
    const headingIndex = lines.findIndex((line) => HEADING_PATTERN.exec(line)?.[1] === heading);
    if (headingIndex !== -1) {
      const end = sectionEnd(lines, headingIndex);
      let insertAt = end;
      while (insertAt > headingIndex + 1 && lines[insertAt - 1]?.trim() === "") insertAt--;
      return [...lines.slice(0, insertAt), ...ruleLines, ...lines.slice(insertAt), ""].join("\n");
    }
    const section = [`## ${heading}`, ...ruleLines];
    return appendLines(lines, section).join("\n") + "\n";
  }

  if (lines.length === 0) return `${ruleLines.join("\n")}\n`;
  return `${appendLines(lines, ruleLines).join("\n")}\n`;
}
