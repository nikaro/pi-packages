import assert from "node:assert";
import { describe, it } from "node:test";
import { parseCommand } from "../parser.ts";

describe("parseCommand", () => {
  it("parses simple command", () => {
    const { segments } = parseCommand("ls -la");
    assert.strictEqual(segments.length, 1);
    assert.strictEqual(segments[0].commandWord, "ls");
  });

  it("parses piped commands", () => {
    const { segments } = parseCommand("ls | grep foo");
    assert.strictEqual(segments.length, 2);
    assert.strictEqual(segments[0].commandWord, "ls");
    assert.strictEqual(segments[1].commandWord, "grep");
  });

  it("parses chained commands", () => {
    const { segments } = parseCommand("git add . && git commit -m 'test'");
    assert.strictEqual(segments.length, 2);
    assert.strictEqual(segments[0].commandWord, "git");
    assert.strictEqual(segments[1].commandWord, "git");
  });

  it("parses or commands", () => {
    const { segments } = parseCommand("cmd1 || cmd2");
    assert.strictEqual(segments.length, 2);
    assert.strictEqual(segments[0].commandWord, "cmd1");
    assert.strictEqual(segments[1].commandWord, "cmd2");
  });

  it("respects single quotes", () => {
    const { segments } = parseCommand("echo 'a && b' | cat");
    assert.strictEqual(segments.length, 2);
    assert.strictEqual(segments[0].commandWord, "echo");
    assert.strictEqual(segments[1].commandWord, "cat");
  });

  it("respects double quotes", () => {
    const { segments } = parseCommand('echo "a | b" && true');
    assert.strictEqual(segments.length, 2);
    assert.strictEqual(segments[0].commandWord, "echo");
    assert.strictEqual(segments[1].commandWord, "true");
  });

  describe("separators", () => {
    it("splits on background &", () => {
      const { segments } = parseCommand("sleep 10 & rm -rf /");
      assert.strictEqual(segments.length, 2);
      assert.strictEqual(segments[0].commandWord, "sleep");
      assert.strictEqual(segments[1].commandWord, "rm");
    });

    it("splits & without surrounding whitespace", () => {
      const { segments } = parseCommand("foo&bar");
      assert.strictEqual(segments.length, 2);
      assert.strictEqual(segments[0].commandWord, "foo");
      assert.strictEqual(segments[1].commandWord, "bar");
    });

    it("splits on unquoted newlines", () => {
      const { segments } = parseCommand("echo a\nrm x");
      assert.strictEqual(segments.length, 2);
      assert.strictEqual(segments[0].commandWord, "echo");
      assert.strictEqual(segments[1].commandWord, "rm");
    });

    it("splits on |& as one pipe operator", () => {
      const { segments } = parseCommand("cmd1 |& cmd2");
      assert.strictEqual(segments.length, 2);
      assert.strictEqual(segments[0].commandWord, "cmd1");
      assert.strictEqual(segments[1].commandWord, "cmd2");
    });

    it("does not split fd duplication 2>&1", () => {
      const { segments } = parseCommand("foo 2>&1 | bar");
      assert.strictEqual(segments.length, 2);
      assert.strictEqual(segments[0].raw, "foo 2>&1");
      assert.strictEqual(segments[1].commandWord, "bar");
    });

    it("does not split &> redirection", () => {
      const { segments } = parseCommand("foo &>log");
      assert.strictEqual(segments.length, 1);
      assert.strictEqual(segments[0].raw, "foo &>log");
    });

    it("does not split >& redirection", () => {
      const { segments } = parseCommand("foo >&2");
      assert.strictEqual(segments.length, 1);
    });

    it("does not split <& fd duplication", () => {
      const { segments } = parseCommand("foo <&3");
      assert.strictEqual(segments.length, 1);
    });

    it("does not split escaped semicolon", () => {
      const { segments } = parseCommand("find . -name x -exec rm {} \\;");
      assert.strictEqual(segments.length, 1);
      assert.ok(segments[0].raw.endsWith("\\;"));
    });

    it("does not split escaped ampersand", () => {
      const { segments } = parseCommand("echo a\\&b");
      assert.strictEqual(segments.length, 1);
    });

    it("does not split backslash line continuation", () => {
      const { segments } = parseCommand("echo a \\\nb");
      assert.strictEqual(segments.length, 1);
    });
  });

  describe("substitution regions", () => {
    it("decomposes command substitution into inner segments", () => {
      const { segments, unresolved } = parseCommand("echo $(sudo x)");
      assert.strictEqual(segments.length, 2);
      assert.strictEqual(segments[0].raw, "echo $(sudo x)");
      assert.strictEqual(segments[1].raw, "sudo x");
      assert.strictEqual(unresolved.length, 0);
    });

    it("decomposes substitution content with separators", () => {
      const { segments } = parseCommand("echo $(ls | wc)");
      assert.strictEqual(segments.length, 3);
      assert.strictEqual(segments[0].raw, "echo $(ls | wc)");
      assert.strictEqual(segments[1].commandWord, "ls");
      assert.strictEqual(segments[2].commandWord, "wc");
    });

    it("decomposes backtick substitution", () => {
      const { segments } = parseCommand("echo `sudo x`");
      assert.strictEqual(segments.length, 2);
      assert.strictEqual(segments[1].raw, "sudo x");
    });

    it("decomposes process substitution", () => {
      const { segments } = parseCommand("diff <(sort a) b");
      assert.strictEqual(segments.length, 2);
      assert.strictEqual(segments[0].raw, "diff <(sort a) b");
      assert.strictEqual(segments[1].raw, "sort a");
    });

    it("decomposes nested substitution", () => {
      const { segments } = parseCommand("echo $(a $(b))");
      assert.strictEqual(segments.length, 3);
      assert.strictEqual(segments[1].raw, "a $(b)");
      assert.strictEqual(segments[2].raw, "b");
    });

    it("quoted paren does not close a region", () => {
      const { segments, unresolved } = parseCommand('echo $(echo ")")');
      assert.strictEqual(unresolved.length, 0);
      assert.strictEqual(segments.length, 2);
      assert.strictEqual(segments[0].raw, 'echo $(echo ")")');
      assert.strictEqual(segments[1].commandWord, "echo");
    });

    it("reports unterminated substitution as unresolved", () => {
      const { unresolved } = parseCommand("echo $(x");
      assert.ok(unresolved.length > 0);
    });

    it("treats $(( )) arithmetic as atomic literal", () => {
      const { segments, unresolved } = parseCommand("echo $((1+2))");
      assert.strictEqual(segments.length, 1);
      assert.strictEqual(segments[0].raw, "echo $((1+2))");
      assert.strictEqual(unresolved.length, 0);
    });

    it("ignores substitution inside single quotes", () => {
      const { segments, unresolved } = parseCommand("echo '$(sudo x)'");
      assert.strictEqual(segments.length, 1);
      assert.strictEqual(unresolved.length, 0);
    });

    it("decomposes substitution inside double quotes", () => {
      const { segments } = parseCommand('echo "$(sudo x)"');
      assert.strictEqual(segments.length, 2);
      assert.strictEqual(segments[1].raw, "sudo x");
    });

    it("flags heredocs as unresolved", () => {
      const { unresolved } = parseCommand("cat <<EOF");
      assert.ok(unresolved.includes("heredoc"));
    });

    it("does not flag herestrings", () => {
      const { segments, unresolved } = parseCommand('cat <<< "x"');
      assert.strictEqual(unresolved.length, 0);
      assert.strictEqual(segments.length, 1);
    });

    it("reports excessive nesting as unresolved", () => {
      const deep = `${"$(".repeat(10)}x${")".repeat(10)}`;
      const { unresolved } = parseCommand(deep);
      assert.ok(unresolved.length > 0);
    });
  });
});
