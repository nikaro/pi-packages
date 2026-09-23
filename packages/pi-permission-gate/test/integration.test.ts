import assert from "node:assert";
import { describe, it } from "node:test";
import { compilePattern, matchPattern } from "../matcher.ts";
import { parseCommand } from "../parser.ts";

describe("integration: bash allows and denies", () => {
  it("allows ls when ls is in allowed list", () => {
    const segments = parseCommand("ls -la");
    assert.ok(segments.length > 0);
    assert.strictEqual(segments[0].raw, "ls -la");
    assert.ok(matchPattern(compilePattern("ls *"), segments[0].raw));
    // Literal "ls" also matches via prefix logic, so use a non-matching literal
    assert.ok(!matchPattern(compilePattern("cat"), segments[0].raw));
  });

  it("allows docker ps when docker ps is in allowed list", () => {
    const segments = parseCommand("docker ps");
    assert.ok(segments.length > 0);
    assert.strictEqual(segments[0].raw, "docker ps");
    assert.ok(matchPattern(compilePattern("docker ps *"), segments[0].raw));
    assert.ok(
      !matchPattern(compilePattern("docker ps *"), segments[0].commandWord),
    );
  });

  it("denies sudo even when compound", () => {
    const segments = parseCommand("echo hello && sudo ls");
    const sudoSeg = segments.find((s) => s.commandWord === "sudo");
    assert.ok(sudoSeg);
    assert.strictEqual(sudoSeg.raw, "sudo ls");
    assert.ok(matchPattern(compilePattern("sudo *"), sudoSeg.raw));
  });

  it("matches glob on compound commands", () => {
    const segments = parseCommand("git status && git diff");
    assert.strictEqual(segments.length, 2);
    assert.ok(matchPattern(compilePattern("git status *"), segments[0].raw));
    assert.ok(matchPattern(compilePattern("git diff *"), segments[1].raw));
  });
});
