import assert from "node:assert";
import { describe, it } from "node:test";
import { compilePattern, matchPattern } from "../matcher.ts";

describe("compilePattern", () => {
  it("compiles literal", () => {
    const p = compilePattern("git status");
    assert.strictEqual(p.regex, null);
    assert.strictEqual(p.literal, "git status");
  });

  it("compiles glob with *", () => {
    const p = compilePattern("git *");
    assert.ok(p.regex);
    assert.strictEqual(p.literal, null);
  });

  it("compiles glob with ?", () => {
    const p = compilePattern("git ?");
    assert.ok(p.regex);
  });
});

describe("matchPattern", () => {
  it("literal exact match", () => {
    const p = compilePattern("ls");
    assert.ok(matchPattern(p, "ls"));
    assert.ok(!matchPattern(p, "lsa"));
  });

  it("literal prefix match", () => {
    const p = compilePattern("git status");
    assert.ok(matchPattern(p, "git status"));
    assert.ok(matchPattern(p, "git status --short"));
    assert.ok(!matchPattern(p, "git stash"));
  });

  it("glob * matches any chars", () => {
    const p = compilePattern("git *");
    assert.ok(matchPattern(p, "git status"));
    assert.ok(matchPattern(p, "git log --oneline"));
    // Trailing " *" makes the space optional so bare commands match too
    assert.ok(matchPattern(p, "git"));
    assert.ok(!matchPattern(p, "gitx"));
  });

  it("glob ? matches one char", () => {
    const p = compilePattern("a?c");
    assert.ok(matchPattern(p, "abc"));
    assert.ok(!matchPattern(p, "abbc"));
  });

  it("glob matches path patterns", () => {
    const p = compilePattern("/etc/*");
    assert.ok(matchPattern(p, "/etc/passwd"));
    assert.ok(!matchPattern(p, "/usr/etc/foo"));
  });
});
