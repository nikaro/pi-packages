import type { ThemeColor } from "@earendil-works/pi-coding-agent";

/** Wraps text in the theme colour for a token. */
export type ColorFn = (token: ThemeColor, s: string) => string;

// Nerd Font glyphs for the footer sections.
export const footerIcons = {
  model: "\udb81\udea9 ",
  directory: "\uf4d3 ",
  branch: "\uf126",
  worktree: "\u{f0405}",
  contextWindow: "\uee9c",
} as const;

// One glyph per git status counter, and its colour.
export const gitDisplayIcons = {
  staged: "●",
  unstaged: "~",
  untracked: "U",
  ahead: "↑",
  behind: "↓",
} as const;

export const gitStatusColors: Record<keyof typeof gitDisplayIcons, ThemeColor> = {
  staged: "success",
  unstaged: "warning",
  untracked: "dim",
  ahead: "accent",
  behind: "warning",
};

// One colour and glyph per thinking level: the circle fills up as the level
// rises.
export const thinkingLevelColors: Record<string, ThemeColor> = {
  off: "dim",
  minimal: "thinkingMinimal",
  low: "thinkingLow",
  medium: "thinkingMedium",
  high: "thinkingHigh",
  xhigh: "thinkingXhigh",
  max: "thinkingMax",
};

export const thinkingLevelIcons: Record<string, string> = {
  off: "○",
  minimal: "○",
  low: "◔",
  medium: "◑",
  high: "◕",
  xhigh: "●",
  max: "●",
};
