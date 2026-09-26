import { describe, it, expect } from "vitest";
import { stripSgr } from "./helpers.ts";
import { packFooterLines, SEP_W, SEPARATOR } from "../layout.ts";
import { formatContextBar, wrapStatusToChunks } from "../format.ts";
import { visibleWidth } from "@earendil-works/pi-tui";

// Minimal stand-ins for the real footer sections. The left sections need
// 119 visible columns, the full single line 159 — the boundary tests below
// are tuned to those widths.
const DIR = "📁 auth";
const BRANCH = "⎇ feat/plan-040-jwt-cookie-security+~3";
const WORKTREE = "⛅ feat/plan-040-jwt-cookie-security";
const MODEL = "🧠 claude-sonnet-4-6";
const THINKING = "◕ high";
const STATS = "↑141 ↓42k R8.7M W220k $4.25 116k/977k";

/**
 * Rebuilds the layout logic from index.ts (packing, forced split, context
 * bar, clamping) so the tests can exercise the whole pipeline without a
 * live TUI.
 */
function buildLines(
  width: number,
  pct: number,
  splitThreshold = 150,
  extraSections: string[] = [],
) {
  const leftSections = [DIR, BRANCH, WORKTREE, MODEL, THINKING, ...extraSections].filter(Boolean);
  let groups = packFooterLines([...leftSections, STATS], width, SEP_W);
  if (groups.length < 2 && width < splitThreshold && leftSections.length > 0) {
    groups = [leftSections, [STATS]];
  }
  return groups
    .map((g, idx) => {
      let line = g.join(SEPARATOR);
      if (idx === groups.length - 1) {
        const remaining = width - visibleWidth(line) - (line ? SEP_W : 0);
        const bar = formatContextBar((t, s) => s, pct, remaining);
        if (bar) line = line ? line + SEPARATOR + bar : bar;
      }
      return line;
    })
    .map((l) => "\x1b[0m" + l); // dummy escape, to exercise the stripping below
}

describe("render glue simulation", () => {
  it("wide terminal (200 cols): single line, nothing cut, bar fills the rest", () => {
    const lines = buildLines(200, 12);
    expect(lines.length).toBe(1);
    expect(stripSgr(lines[0]!)).toContain("116k/977k");
    expect(visibleWidth(stripSgr(lines[0]!))).toBeLessThanOrEqual(200);
    expect(stripSgr(lines[0]!)).toContain("12%");
  });

  it("158 cols (one short of fitting): two lines, nothing lost", () => {
    const lines = buildLines(158, 12);
    expect(lines.length).toBe(2);
    expect(stripSgr(lines[0]!)).toContain("auth");
    expect(stripSgr(lines[0]!)).toContain("feat/plan-");
    expect(stripSgr(lines[1]!)).toContain("116k/977k");
    expect(stripSgr(lines[1]!)).toContain("12%");
  });

  it("narrow (69 cols): three lines", () => {
    const lines = buildLines(69, 12);
    expect(lines.length).toBe(3);
    const all = lines.map((l) => stripSgr(l)).join(" | ");
    expect(all).toContain("116k/977k");
    expect(all).toContain("12%");
  });

  it("below splitThreshold but fits on one line: forced two lines", () => {
    const lines = buildLines(165, 12, 200);
    expect(lines.length).toBe(2);
  });

  it("very narrow (40 cols): bar dropped, stats kept, no line wider than 40", () => {
    const lines = buildLines(40, 12);
    const stripped = lines.map((l) => stripSgr(l));
    expect(stripped.every((l) => !l.includes("%"))).toBe(true);
    expect(stripped.join(" ")).toContain("116k/977k");
    expect(lines.every((l) => visibleWidth(stripSgr(l)) <= 40)).toBe(true);
  });

  it("extension status wraps without truncation on a 158-col terminal", () => {
    const STATUS = "⚠ litellm token invalid — re-auth required";
    const lines = buildLines(158, 12, 150, [STATUS]);
    const stripped = lines.map((l) => stripSgr(l));
    expect(stripped.join(" ")).toContain(STATUS);
    expect(lines.every((l) => visibleWidth(stripSgr(l)) <= 158)).toBe(true);
  });

  it("an oversized extension status wraps through the production path without truncation", () => {
    const LONG =
      "⚠ litellm token invalid — re-auth required: " +
      "gcloud auth application-default login (see https://support.google.com/a/answer/9368756 for details) — check Settings → Auth for more context " +
      "and verify that your credentials are up-to-date before retrying the long operation that failed";
    expect(visibleWidth(LONG)).toBeGreaterThan(158);
    const chunks = wrapStatusToChunks(LONG, 158);
    const lines = buildLines(158, 12, 150, chunks);
    const stripped = lines.map((l) => stripSgr(l));
    const allText = stripped.join(" ");
    for (const word of stripSgr(LONG).split(/\s+/).filter(Boolean)) {
      expect(allText).toContain(word);
    }
    expect(lines.every((l) => visibleWidth(stripSgr(l)) <= 158)).toBe(true);
  });
});
