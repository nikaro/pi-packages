import assert from "node:assert";
import { describe, it } from "node:test";
import { parseCommand } from "../parser.ts";

describe("parseCommand", () => {
  it("parses simple command", () => {
    const segs = parseCommand("ls -la");
    assert.strictEqual(segs.length, 1);
    assert.strictEqual(segs[0].commandWord, "ls");
  });

  it("parses piped commands", () => {
    const segs = parseCommand("ls | grep foo");
    assert.strictEqual(segs.length, 2);
    assert.strictEqual(segs[0].commandWord, "ls");
    assert.strictEqual(segs[1].commandWord, "grep");
  });

  it("parses chained commands", () => {
    const segs = parseCommand("git add . && git commit -m 'test'");
    assert.strictEqual(segs.length, 2);
    assert.strictEqual(segs[0].commandWord, "git");
    assert.strictEqual(segs[1].commandWord, "git");
  });

  it("parses or commands", () => {
    const segs = parseCommand("cmd1 || cmd2");
    assert.strictEqual(segs.length, 2);
    assert.strictEqual(segs[0].commandWord, "cmd1");
    assert.strictEqual(segs[1].commandWord, "cmd2");
  });

  it("respects single quotes", () => {
    const segs = parseCommand("echo 'a && b' | cat");
    assert.strictEqual(segs.length, 2);
    assert.strictEqual(segs[0].commandWord, "echo");
    assert.strictEqual(segs[1].commandWord, "cat");
  });

  it("respects double quotes", () => {
    const segs = parseCommand('echo "a | b" && true');
    assert.strictEqual(segs.length, 2);
    assert.strictEqual(segs[0].commandWord, "echo");
    assert.strictEqual(segs[1].commandWord, "true");
  });
});
