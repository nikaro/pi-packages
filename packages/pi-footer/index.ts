/**
 * Footer for pi: session info on the left, then the token and cost ledger and
 * a context bar. The layout adapts to the terminal width — one line when
 * everything fits, wrapping to more lines as the terminal narrows. Nothing is
 * cut off: extension statuses wrap word by word, and a single section wider
 * than the terminal is only truncated as a last resort.
 */
import type { ExtensionAPI, ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  formatContextBar,
  formatGitStatusIndicators,
  formatThinkingIndicator,
  formatTokenCount,
  wrapStatusToChunks,
} from "./format.ts";
import { getGitStatus, isInsideLinkedWorktree } from "./git.ts";
import { footerIcons } from "./icons.ts";
import { packFooterLines, SEP_W, SEPARATOR } from "./layout.ts";
import { getContextWindowInfo, getTokenUsageStats } from "./stats.ts";

// Below this terminal width the footer always splits into two lines (info
// above, stats below), even when everything would fit on one.
const SPLIT_THRESHOLD = 150;

export function registerFooter(pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setFooter((tui, theme, footerData) => {
      const unsubscribe = footerData.onBranchChange(() => tui.requestRender());

      return {
        dispose: unsubscribe,
        invalidate() {},
        render(width: number): string[] {
          try {
            const colorize = (token: ThemeColor, s: string) => theme.fg(token, s);
            const model = ctx.model?.name || "no-model";
            const branch = footerData.getGitBranch();
            const directory = process.cwd().split("/").pop() || process.cwd();
            const gitStatus = getGitStatus();
            const gitStatusText = formatGitStatusIndicators(gitStatus, colorize);
            const thinkingLevel = pi.getThinkingLevel();

            const stats = getTokenUsageStats(ctx);
            const {
              percent: contextPercent,
              percentValue: contextPercentValue,
              windowSize: contextWindowSize,
            } = getContextWindowInfo(ctx);

            // Status texts set by extensions with ctx.ui.setStatus. Oversized
            // ones wrap instead of being cut off.
            const statusChunks = [...footerData.getExtensionStatuses().values()]
              .filter(Boolean)
              .flatMap((s) => wrapStatusToChunks(s, width));

            const leftSections = [
              colorize("syntaxFunction", " " + footerIcons.directory + directory),
              branch
                ? colorize(
                    "success",
                    (isInsideLinkedWorktree() ? footerIcons.worktree : footerIcons.branch) +
                      " " +
                      branch +
                      (gitStatusText ? " " + gitStatusText : ""),
                  )
                : "",
              colorize("syntaxType", footerIcons.model + " " + model),
              formatThinkingIndicator(thinkingLevel, colorize),
              ...statusChunks,
            ].filter(Boolean);

            // Token ledger: ↑in ↓out R cache read W cache write $cost, then
            // used/total context tokens.
            const statsParts: string[] = [];
            if (stats.totalInput) statsParts.push("↑" + formatTokenCount(stats.totalInput));
            if (stats.totalOutput) statsParts.push("↓" + formatTokenCount(stats.totalOutput));
            if (stats.totalCacheRead) statsParts.push("R" + formatTokenCount(stats.totalCacheRead));
            if (stats.totalCacheWrite)
              statsParts.push("W" + formatTokenCount(stats.totalCacheWrite));
            // "~" marks an estimate: no part of the ledger is provider-billed.
            if (stats.totalCost)
              statsParts.push((stats.costFromProvider ? "$" : "~$") + stats.totalCost.toFixed(2));

            const contextUsed = contextWindowSize * (contextPercentValue / 100);
            const contextDisplay =
              contextPercent === "?"
                ? "?"
                : formatTokenCount(contextUsed) + "/" + formatTokenCount(contextWindowSize);
            const contextColored =
              contextPercentValue > 95
                ? theme.fg("error", contextDisplay)
                : contextPercentValue > 80
                  ? theme.fg("warning", contextDisplay)
                  : contextDisplay;
            statsParts.push(contextColored);
            const statsSection = theme.fg("dim", statsParts.join(" "));

            // Pack sections left to right; whatever does not fit wraps to the
            // next line. The context bar fills the remainder of the last line
            // and is dropped when there is no room for it.
            const separator = theme.fg("dim", SEPARATOR);
            let groups = packFooterLines([...leftSections, statsSection], width, SEP_W);
            if (groups.length < 2 && width < SPLIT_THRESHOLD && leftSections.length > 0) {
              groups = [leftSections, [statsSection]];
            }

            return groups
              .map((group, idx) => {
                let line = group.join(separator);
                if (idx === groups.length - 1) {
                  const remaining = width - visibleWidth(line) - (line ? SEP_W : 0);
                  const contextBar = formatContextBar(colorize, contextPercentValue, remaining);
                  if (contextBar) {
                    line = line ? line + separator + contextBar : contextBar;
                  }
                }
                return truncateToWidth(line, width);
              })
              .filter((line) => line.length > 0);
          } catch (e) {
            console.error("[pi-footer] render error:", e);
            return [];
          }
        },
      };
    });
  });
}

export default registerFooter;
