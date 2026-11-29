/**
 * Output limits shared by both fetch paths: pi's standard truncation
 * (head-first), with the full text kept in a temp file when it is cut.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  truncateHead,
} from "@earendil-works/pi-coding-agent";

export interface FinalizedMarkdown {
  markdown: string;
  /** True when the text was cut to pi's standard limits. */
  truncated: boolean;
  /** File holding the untruncated text; set when `truncated` is true. */
  fullOutputPath?: string;
}

export async function finalize(markdown: string): Promise<FinalizedMarkdown> {
  const truncation = truncateHead(markdown, {
    maxLines: DEFAULT_MAX_LINES,
    maxBytes: DEFAULT_MAX_BYTES,
  });
  if (!truncation.truncated) return { markdown, truncated: false };

  const dir = await mkdtemp(join(tmpdir(), "pi-web-tools-"));
  const fullOutputPath = join(dir, "output.md");
  await writeFile(fullOutputPath, markdown, "utf8");

  const omittedLines = truncation.totalLines - truncation.outputLines;
  const omittedBytes = truncation.totalBytes - truncation.outputBytes;
  const notice =
    `\n\n[Output truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines` +
    ` (${formatSize(truncation.outputBytes)} of ${formatSize(truncation.totalBytes)}).` +
    ` ${omittedLines} lines (${formatSize(omittedBytes)}) omitted.` +
    ` Full output saved to: ${fullOutputPath}]`;
  return { markdown: truncation.content + notice, truncated: true, fullOutputPath };
}
