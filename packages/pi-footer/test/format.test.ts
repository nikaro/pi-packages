import { describe, it, expect } from "vitest";
import { visibleWidth } from "@earendil-works/pi-tui";
import { stripSgr } from "./helpers.ts";
import {
  formatTokenCount,
  formatContextBar,
  formatGitStatusIndicators,
  formatThinkingIndicator,
  wrapStatusToChunks,
} from "../format.ts";
import { thinkingLevelColors, type ColorFn } from "../icons.ts";

// Passthrough colour: tests check structure, not actual colours.
const mockColor: ColorFn = (_token, text) => text;

describe("formatTokenCount", () => {
  it("returns '0' for zero", () => {
    expect(formatTokenCount(0)).toBe("0");
  });

  it("returns raw number below 1K", () => {
    expect(formatTokenCount(500)).toBe("500");
  });

  it("returns '1.0k' for exactly 1024", () => {
    expect(formatTokenCount(1024)).toBe("1.0k");
  });

  it("returns '10k' for 10240", () => {
    expect(formatTokenCount(10240)).toBe("10k");
  });

  it("returns '1.0M' for exactly 1M", () => {
    expect(formatTokenCount(1048576)).toBe("1.0M");
  });

  it("returns '10M' for 10M", () => {
    expect(formatTokenCount(10485760)).toBe("10M");
  });
});

describe("formatContextBar", () => {
  it("returns empty string when totalSpace is too small", () => {
    expect(formatContextBar(mockColor, 50, 0)).toBe("");
    expect(formatContextBar(mockColor, 50, 1)).toBe("");
    expect(formatContextBar(mockColor, 50, 2)).toBe("");
  });

  it("0% produces a bar of empty segments (not empty string)", () => {
    const result = formatContextBar(mockColor, 0, 10);
    expect(result).not.toBe("");
    expect(result).toContain("0%");
    expect(result).toContain("━━━");
    expect(result).not.toContain("50%");
    expect(result).not.toContain("100%");
  });

  it("50% produces half-filled bar", () => {
    const result = formatContextBar(mockColor, 50, 10);
    expect(result).not.toBe("");
    expect(result).toContain("50%");
  });

  it("100% produces full bar", () => {
    const result = formatContextBar(mockColor, 100, 10);
    expect(result).not.toBe("");
    expect(result).toContain("100%");
  });

  it("returns bar with icon and percentage", () => {
    const result = formatContextBar(mockColor, 75, 10);
    expect(result).toContain("75%");
  });

  it("occupies exactly totalSpace visible columns", () => {
    expect(visibleWidth(formatContextBar(mockColor, 50, 24))).toBe(24);
    expect(visibleWidth(formatContextBar(mockColor, 100, 30))).toBe(30);
    expect(visibleWidth(formatContextBar(mockColor, 0, 16))).toBe(16);
  });

  it("returns empty when the fixed overhead alone would not fit", () => {
    expect(formatContextBar(mockColor, 50, 7)).toBe("");
    expect(formatContextBar(mockColor, 100, 8)).toBe("");
  });
});

describe("formatGitStatusIndicators", () => {
  const emptyStatus = {
    staged: 0,
    unstaged: 0,
    untracked: 0,
    ahead: 0,
    behind: 0,
  };

  it("zero counts returns empty string", () => {
    expect(formatGitStatusIndicators(emptyStatus, mockColor)).toBe("");
  });

  it("staged > 0 shows indicator", () => {
    const result = formatGitStatusIndicators({ ...emptyStatus, staged: 3 }, mockColor);
    expect(result).toContain("●3");
  });

  it("multiple counts shows all indicators", () => {
    const result = formatGitStatusIndicators(
      { ...emptyStatus, staged: 2, unstaged: 5, untracked: 1 },
      mockColor,
    );
    expect(result).toContain("●2");
    expect(result).toContain("~5");
    expect(result).toContain("U1");
  });

  it("ahead and behind show indicators", () => {
    const result = formatGitStatusIndicators({ ...emptyStatus, ahead: 3, behind: 1 }, mockColor);
    expect(result).toContain("↑3");
    expect(result).toContain("↓1");
  });
});

describe("formatThinkingIndicator", () => {
  it("off renders the open circle in dim", () => {
    expect(formatThinkingIndicator("off", mockColor)).toBe("○ off");
  });

  it.each([
    ["minimal", "○"],
    ["low", "◔"],
    ["medium", "◑"],
    ["high", "◕"],
    ["xhigh", "●"],
    ["max", "●"],
  ])("renders the %s glyph", (level, glyph) => {
    expect(formatThinkingIndicator(level, mockColor)).toBe(`${glyph} ${level}`);
  });

  it("uses themed colour tokens per level", () => {
    expect(thinkingLevelColors["max"]).toBe("thinkingMax");
    expect(thinkingLevelColors["high"]).toBe("thinkingHigh");
  });

  it("falls back for unknown levels", () => {
    expect(formatThinkingIndicator("unknown", mockColor)).toBe("◑ unknown");
  });
});

describe("wrapStatusToChunks", () => {
  it("short status fits → returned unchanged (including ANSI)", () => {
    const status = "\u001b[33m⚠ token invalid\u001b[0m";
    const chunks = wrapStatusToChunks(status, 80);
    expect(chunks).toEqual([status]);
  });

  it("empty status → [status]", () => {
    expect(wrapStatusToChunks("", 80)).toEqual([""]);
    expect(wrapStatusToChunks("   ", 80)).toEqual(["   "]);
  });

  it("oversized status wraps: no content loss, every chunk ≤ width", () => {
    const colored = "\u001b[33m⚠\u001b[0m";
    const words = Array.from({ length: 40 }, (_, i) => `word${i}`);
    const status = colored + " " + words.join(" ");
    const width = 40;
    const chunks = wrapStatusToChunks(status, width);
    expect(chunks.every((c) => visibleWidth(c) <= width)).toBe(true);
    const joined = chunks.map(stripSgr).join(" ").replace(/\s+/g, " ").trim();
    const original = stripSgr(status).replace(/\s+/g, " ").trim();
    expect(joined).toBe(original);
  });

  it("oversized single word (URL) splits without loss", () => {
    const url = "https://" + "a".repeat(192);
    const width = 30;
    const chunks = wrapStatusToChunks(url, width);
    expect(chunks.map(stripSgr).join("")).toBe(stripSgr(url));
    expect(chunks.every((c) => visibleWidth(c) <= width)).toBe(true);
  });

  it("word-wider-than-width preserves ANSI — concatenated raw string equals input", () => {
    const longWord = "\u001b[31m" + "Z".repeat(60) + "\u001b[0m";
    const width = 20;
    const chunks = wrapStatusToChunks(longWord, width);
    expect(chunks.some((c) => c.includes("\u001b[31m"))).toBe(true);
    expect(chunks.join("")).toBe(longWord);
    expect(chunks.every((c) => visibleWidth(c) <= width)).toBe(true);
  });
});
