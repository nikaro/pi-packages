import { describe, it, expect } from "vitest";
import { visibleWidth } from "@earendil-works/pi-tui";
import { packFooterLines, SEP_W } from "../layout.ts";

/** Visible width of chunks joined by a separator of `sepWidth` columns. */
function measureChunks(chunks: string[], sepWidth = SEP_W): number {
  let w = 0;
  for (let i = 0; i < chunks.length; i++) {
    w += (i > 0 ? sepWidth : 0) + visibleWidth(chunks[i]!);
  }
  return w;
}

// Plain single-character sections keep the math readable; packFooterLines
// only measures them, it does not render them.
const DIR = "a";
const BRANCH = "b".repeat(40);
const WORKTREE = "w".repeat(40);
const MODEL = "model";
const THINKING = "high";
const STATS = "s".repeat(20);

describe("measureChunks", () => {
  it("measures a single chunk", () => {
    expect(measureChunks(["abcde"])).toBe(5);
  });

  it("measures joined chunks with the separator", () => {
    expect(measureChunks(["ab", "cde"])).toBe(8);
    expect(measureChunks(["ab", "cde", "fg"])).toBe(13);
  });

  it("measures empty chunks as zero", () => {
    expect(measureChunks([])).toBe(0);
  });
});

describe("packFooterLines", () => {
  it("returns an empty array for empty chunks", () => {
    expect(packFooterLines([], 100, 3)).toEqual([]);
  });

  it("keeps everything on one line when it fits", () => {
    const chunks = [DIR, BRANCH, WORKTREE, MODEL, THINKING, STATS];
    const groups = packFooterLines(chunks, measureChunks(chunks) + 10, SEP_W);
    expect(groups).toEqual([chunks]);
  });

  it("fits exactly means one line (the boundary is inclusive)", () => {
    const chunks = [DIR, BRANCH];
    const width = measureChunks(chunks);
    expect(packFooterLines(chunks, width, SEP_W)).toEqual([chunks]);
  });

  it("wraps the tail to a second line when it no longer fits", () => {
    const chunks = [DIR, BRANCH, WORKTREE, MODEL, THINKING, STATS];
    const oneLineW = measureChunks(chunks);

    const groups = packFooterLines(chunks, oneLineW - 1, SEP_W);
    expect(groups).toEqual([[DIR, BRANCH, WORKTREE, MODEL, THINKING], [STATS]]);
  });

  it("wraps left sections when they alone overflow (three lines)", () => {
    const chunks = [DIR, BRANCH, WORKTREE, MODEL, THINKING, STATS];
    const groups = packFooterLines(chunks, 70, SEP_W);
    expect(groups).toEqual([[DIR, BRANCH], [WORKTREE, MODEL, THINKING], [STATS]]);
  });

  it("gives an over-wide chunk its own line", () => {
    const huge = "x".repeat(120);
    const groups = packFooterLines([DIR, huge, STATS], 60, SEP_W);
    expect(groups).toEqual([[DIR], [huge], [STATS]]);
  });

  it("splits per chunk on a near-zero width", () => {
    const groups = packFooterLines([DIR, MODEL], 0, SEP_W);
    expect(groups).toEqual([[DIR], [MODEL]]);
  });

  it("respects a custom separator width", () => {
    expect(packFooterLines(["a", "b".repeat(40)], 41, 0)).toHaveLength(1);
    expect(packFooterLines(["a", "b".repeat(40)], 41, SEP_W)).toHaveLength(2);
  });

  it("measures ANSI-escaped chunks by their visible width only", () => {
    const plain = "branch";
    const ansi = "\x1b[32mbranch\x1b[0m";
    const plainGroups = packFooterLines([plain, "stats"], 20, 3);
    const ansiGroups = packFooterLines([ansi, "stats"], 20, 3);
    expect(plainGroups.map((g) => g.length)).toEqual(ansiGroups.map((g) => g.length));
    expect(plainGroups.length).toBe(1);
  });
});
