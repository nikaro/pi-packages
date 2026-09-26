import { visibleWidth } from "@earendil-works/pi-tui";
import {
  footerIcons,
  gitDisplayIcons,
  gitStatusColors,
  thinkingLevelColors,
  thinkingLevelIcons,
  type ColorFn,
} from "./icons.ts";

// Token counts use binary units (1k = 1024).
const TOKEN_K = 1_024;
const TOKEN_M = 1_048_576;

/** Shorten a token count for display: 980, 1.0k, 10k, 1.0M, 10M. */
export function formatTokenCount(count: number): string {
  if (count < TOKEN_K) return count.toString();
  if (count < TOKEN_K * 10) return (count / TOKEN_K).toFixed(1) + "k";
  if (count < TOKEN_M) return Math.round(count / TOKEN_K) + "k";
  if (count < TOKEN_M * 10) return (count / TOKEN_M).toFixed(1) + "M";
  return Math.round(count / TOKEN_M) + "M";
}

/**
 * Context progress bar, sized to occupy exactly `totalSpace` visible columns:
 * icon, two spaces, the bar itself, a space, and the percentage label. The
 * bar colour follows how full the context is (green up to 70%, yellow to
 * 90%, red beyond). Returns "" when there is no room for the icon, the
 * label and at least one bar segment.
 */
export function formatContextBar(
  colorize: ColorFn,
  percentValue: number,
  totalSpace: number,
): string {
  const pct = Math.min(1, Math.max(0, percentValue / 100));
  const pctLabel = Math.round(Math.max(0, percentValue)) + "%";
  // Fixed overhead: icon (1) + "  " (2) + " " (1) + percentage label
  const barLength = totalSpace - 4 - pctLabel.length;
  if (barLength < 1) return "";

  const filledLength = percentValue > 0 ? Math.max(1, Math.round(pct * barLength)) : 0;
  const emptyLength = barLength - filledLength;

  const barToken = pct >= 0.9 ? "error" : pct >= 0.7 ? "warning" : "syntaxString";
  const filledBar = filledLength > 0 ? colorize(barToken, "━".repeat(filledLength)) : "";
  const emptyBar = emptyLength > 0 ? colorize("dim", "━".repeat(emptyLength)) : "";

  return (
    colorize(barToken, footerIcons.contextWindow) +
    "  " +
    filledBar +
    emptyBar +
    " " +
    colorize(barToken, pctLabel)
  );
}

/** Compact git counters, e.g. "●2~5U1↑3", one glyph per non-zero counter. */
export function formatGitStatusIndicators(
  gitStatus: { staged: number; unstaged: number; untracked: number; ahead: number; behind: number },
  colorize: ColorFn,
): string {
  const statusParts: string[] = [];
  if (gitStatus.staged > 0)
    statusParts.push(colorize(gitStatusColors.staged, gitDisplayIcons.staged + gitStatus.staged));
  if (gitStatus.unstaged > 0)
    statusParts.push(
      colorize(gitStatusColors.unstaged, gitDisplayIcons.unstaged + gitStatus.unstaged),
    );
  if (gitStatus.untracked > 0)
    statusParts.push(
      colorize(gitStatusColors.untracked, gitDisplayIcons.untracked + gitStatus.untracked),
    );
  if (gitStatus.ahead > 0)
    statusParts.push(colorize(gitStatusColors.ahead, gitDisplayIcons.ahead + gitStatus.ahead));
  if (gitStatus.behind > 0)
    statusParts.push(colorize(gitStatusColors.behind, gitDisplayIcons.behind + gitStatus.behind));
  return statusParts.join("");
}

/** Thinking level with its fill-ramp glyph, e.g. "◑ medium". */
export function formatThinkingIndicator(thinkingLevel: string, colorize: ColorFn): string {
  return colorize(
    thinkingLevelColors[thinkingLevel] || "dim",
    `${thinkingLevelIcons[thinkingLevel] || "◑"} ${thinkingLevel}`,
  );
}

/**
 * Wrap an extension status into chunks that fit the terminal. Statuses may
 * contain ANSI colour codes, which have zero visible width and must never be
 * split in half. The rules:
 *
 * - fits the width → returned unchanged, including the ANSI codes
 * - too long → word wrap; each chunk keeps whole words
 * - a single word wider than the terminal → split at character level, ANSI
 *   codes still intact
 *
 * No content is dropped: every chunk is at most `width` visible columns wide.
 */
export function wrapStatusToChunks(status: string, width: number): string[] {
  if (width <= 0 || !status.trim()) return [status];
  if (visibleWidth(status) <= width) return [status];

  // Split on whitespace only, so ANSI codes (which contain no whitespace)
  // stay attached to the words they colour.
  const words = status.split(/(\s+)/).filter((w) => w !== "");
  const chunks: string[] = [];
  let current = "";
  let currentW = 0;

  // Split one over-wide word at character level. ANSI codes are appended
  // whole: they contribute no visible width.
  function splitWideWord(word: string): string[] {
    const result: string[] = [];
    let sub = "";
    let subW = 0;
    let i = 0;
    while (i < word.length) {
      if (word[i] === "\x1b") {
        const end = word.indexOf("m", i + 1);
        if (end !== -1) {
          sub += word.slice(i, end + 1);
          i = end + 1;
          continue;
        }
      }
      const char = word[i]!;
      const charW = visibleWidth(char);
      if (subW + charW > width && sub !== "") {
        result.push(sub);
        sub = char;
        subW = charW;
      } else {
        sub += char;
        subW += charW;
      }
      i++;
    }
    if (sub !== "") result.push(sub);
    return result.length > 0 ? result : [word];
  }

  function flushCurrent() {
    if (current !== "") {
      chunks.push(current);
      current = "";
      currentW = 0;
    }
  }

  for (const word of words) {
    if (/^\s+$/.test(word)) continue;
    const wordW = visibleWidth(word);

    if (wordW > width) {
      flushCurrent();
      const subChunks = splitWideWord(word);
      for (let j = 0; j < subChunks.length - 1; j++) {
        chunks.push(subChunks[j]!);
      }
      const last = subChunks[subChunks.length - 1]!;
      current = last;
      currentW = visibleWidth(last);
    } else if (currentW === 0) {
      current = word;
      currentW = wordW;
    } else if (currentW + 1 + wordW <= width) {
      current += " " + word;
      currentW += 1 + wordW;
    } else {
      flushCurrent();
      current = word;
      currentW = wordW;
    }
  }
  flushCurrent();

  return chunks.length > 0 ? chunks : [status];
}
