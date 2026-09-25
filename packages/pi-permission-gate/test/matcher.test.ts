import { describe, expect, it } from "vitest";
import { compilePattern, matchPattern } from "../matcher.ts";

describe("compilePattern", () => {
  it("compiles a literal", () => {
    const p = compilePattern("git status");
    expect(p.regex).toBeNull();
    expect(p.literal).toBe("git status");
  });

  it("compiles a glob with *", () => {
    const p = compilePattern("git *");
    expect(p.regex).toBeTruthy();
    expect(p.literal).toBeNull();
  });

  it("compiles a glob with ?", () => {
    const p = compilePattern("git ?");
    expect(p.regex).toBeTruthy();
  });
});

describe("matchPattern", () => {
  it("matches a literal exactly", () => {
    const p = compilePattern("ls");
    expect(matchPattern(p, "ls")).toBe(true);
    expect(matchPattern(p, "lsa")).toBe(false);
  });

  it("matches a literal with a prefix", () => {
    const p = compilePattern("git status");
    expect(matchPattern(p, "git status")).toBe(true);
    expect(matchPattern(p, "git status --short")).toBe(true);
    expect(matchPattern(p, "git stash")).toBe(false);
  });

  it("matches any characters with glob *", () => {
    const p = compilePattern("git *");
    expect(matchPattern(p, "git status")).toBe(true);
    expect(matchPattern(p, "git log --oneline")).toBe(true);
    // Trailing " *" makes the space optional so bare commands match too
    expect(matchPattern(p, "git")).toBe(true);
    expect(matchPattern(p, "gitx")).toBe(false);
  });

  it("matches a single character with glob ?", () => {
    const p = compilePattern("a?c");
    expect(matchPattern(p, "abc")).toBe(true);
    expect(matchPattern(p, "abbc")).toBe(false);
  });

  it("matches path patterns", () => {
    const p = compilePattern("/etc/*");
    expect(matchPattern(p, "/etc/passwd")).toBe(true);
    expect(matchPattern(p, "/usr/etc/foo")).toBe(false);
  });
});
