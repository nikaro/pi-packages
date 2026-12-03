import { describe, expect, it } from "vitest";
import { parseCommand } from "../parser.ts";

describe("parseCommand", () => {
  it("parses a simple command", () => {
    const { segments } = parseCommand("ls -la");
    expect(segments).toHaveLength(1);
    expect(segments[0].commandWord).toBe("ls");
  });

  it("parses piped commands", () => {
    const { segments } = parseCommand("ls | grep foo");
    expect(segments).toHaveLength(2);
    expect(segments[0].commandWord).toBe("ls");
    expect(segments[1].commandWord).toBe("grep");
  });

  it("parses chained commands", () => {
    const { segments } = parseCommand("git add . && git commit -m 'test'");
    expect(segments).toHaveLength(2);
    expect(segments[0].commandWord).toBe("git");
    expect(segments[1].commandWord).toBe("git");
  });

  it("parses or commands", () => {
    const { segments } = parseCommand("cmd1 || cmd2");
    expect(segments).toHaveLength(2);
    expect(segments[0].commandWord).toBe("cmd1");
    expect(segments[1].commandWord).toBe("cmd2");
  });

  it("respects single quotes", () => {
    const { segments } = parseCommand("echo 'a && b' | cat");
    expect(segments).toHaveLength(2);
    expect(segments[0].commandWord).toBe("echo");
    expect(segments[1].commandWord).toBe("cat");
  });

  it("respects double quotes", () => {
    const { segments } = parseCommand('echo "a | b" && true');
    expect(segments).toHaveLength(2);
    expect(segments[0].commandWord).toBe("echo");
    expect(segments[1].commandWord).toBe("true");
  });
});

describe("heredocs", () => {
  it("skips the body up to the delimiter", () => {
    const { segments, unresolved } = parseCommand("cat <<EOF\nhello\nworld\nEOF\nls");
    expect(unresolved).toHaveLength(0);
    expect(segments).toHaveLength(2);
    expect(segments[0].raw).toBe("cat <<EOF");
    expect(segments[1].raw).toBe("ls");
  });

  it("does not treat body lines as commands", () => {
    const { segments, unresolved } = parseCommand("cat <<EOF\nsudo rm -rf /\nEOF");
    expect(unresolved).toHaveLength(0);
    expect(segments).toHaveLength(1);
    expect(segments[0].commandWord).toBe("cat");
  });

  it("checks substitutions in an unquoted body", () => {
    const { segments, unresolved } = parseCommand("cat <<EOF\n$(sudo rm x)\nEOF");
    expect(unresolved).toHaveLength(0);
    expect(segments).toHaveLength(2);
    expect(segments[1].raw).toBe("sudo rm x");
  });

  it("checks backticks in an unquoted body", () => {
    const { segments } = parseCommand("cat <<EOF\n`sudo x`\nEOF");
    expect(segments).toHaveLength(2);
    expect(segments[1].raw).toBe("sudo x");
  });

  it("ignores substitutions in a quoted body", () => {
    const { segments, unresolved } = parseCommand("cat <<'EOF'\n$(sudo rm x)\nEOF");
    expect(unresolved).toHaveLength(0);
    expect(segments).toHaveLength(1);
    expect(segments[0].commandWord).toBe("cat");
  });

  it("matches a <<- delimiter after stripping tabs", () => {
    const { segments, unresolved } = parseCommand("cat <<-EOF\n\t\tEOF\nls");
    expect(unresolved).toHaveLength(0);
    expect(segments).toHaveLength(2);
    expect(segments[1].raw).toBe("ls");
  });

  it("does not treat a tab-indented line as the delimiter without <<-", () => {
    const { segments, unresolved } = parseCommand("cat <<EOF\n\tEOF\nls");
    expect(unresolved).toHaveLength(0);
    expect(segments).toHaveLength(1);
  });

  it("reads several bodies in redirection order", () => {
    const { segments, unresolved } = parseCommand("cat <<A <<B\nfirst\nA\nsecond\nB\nls");
    expect(unresolved).toHaveLength(0);
    expect(segments).toHaveLength(2);
    expect(segments[1].raw).toBe("ls");
  });

  it("skips the body after a same-line separator", () => {
    const { segments, unresolved } = parseCommand("cat <<EOF; rm x\nbody\nEOF\nls");
    expect(unresolved).toHaveLength(0);
    expect(segments).toHaveLength(3);
    expect(segments[2].raw).toBe("ls");
  });

  it("treats an unterminated body as data to the end", () => {
    const { segments, unresolved } = parseCommand("cat <<EOF\nfirst\nlast");
    expect(unresolved).toHaveLength(0);
    expect(segments).toHaveLength(1);
  });

  it("reports a computed delimiter as unresolved", () => {
    const { segments, unresolved } = parseCommand("cat <<$D\nbody\nEOF");
    expect(unresolved.includes("heredoc")).toBe(true);
    expect(segments.some((s) => s.commandWord === "body")).toBe(true);
  });

  it("reports an unterminated delimiter quote as unresolved", () => {
    const { unresolved } = parseCommand("cat <<'EOF\nbody\nEOF");
    expect(unresolved.length).toBeGreaterThan(0);
  });

  it("handles a heredoc inside a substitution", () => {
    const { segments, unresolved } = parseCommand("echo $(cat <<EOF\n$(whoami)\nEOF\n)");
    expect(unresolved).toHaveLength(0);
    expect(segments.some((s) => s.raw === "whoami")).toBe(true);
  });

  it("reports a body that crosses a substitution boundary as unresolved", () => {
    const { unresolved } = parseCommand("echo $(cat <<EOF\n)");
    expect(unresolved.length).toBeGreaterThan(0);
  });
});

describe("separators", () => {
  it("splits on background &", () => {
    const { segments } = parseCommand("sleep 10 & rm -rf /");
    expect(segments).toHaveLength(2);
    expect(segments[0].commandWord).toBe("sleep");
    expect(segments[1].commandWord).toBe("rm");
  });

  it("splits & without surrounding whitespace", () => {
    const { segments } = parseCommand("foo&bar");
    expect(segments).toHaveLength(2);
    expect(segments[0].commandWord).toBe("foo");
    expect(segments[1].commandWord).toBe("bar");
  });

  it("splits on unquoted newlines", () => {
    const { segments } = parseCommand("echo a\nrm x");
    expect(segments).toHaveLength(2);
    expect(segments[0].commandWord).toBe("echo");
    expect(segments[1].commandWord).toBe("rm");
  });

  it("splits on |& as one pipe operator", () => {
    const { segments } = parseCommand("cmd1 |& cmd2");
    expect(segments).toHaveLength(2);
    expect(segments[0].commandWord).toBe("cmd1");
    expect(segments[1].commandWord).toBe("cmd2");
  });

  it("does not split fd duplication 2>&1", () => {
    const { segments } = parseCommand("foo 2>&1 | bar");
    expect(segments).toHaveLength(2);
    expect(segments[0].raw).toBe("foo 2>&1");
    expect(segments[1].commandWord).toBe("bar");
  });

  it("does not split &> redirection", () => {
    const { segments } = parseCommand("foo &>log");
    expect(segments).toHaveLength(1);
    expect(segments[0].raw).toBe("foo &>log");
  });

  it("does not split >& redirection", () => {
    const { segments } = parseCommand("foo >&2");
    expect(segments).toHaveLength(1);
  });

  it("does not split <& fd duplication", () => {
    const { segments } = parseCommand("foo <&3");
    expect(segments).toHaveLength(1);
  });

  it("splits ampersand after escaped greater-than", () => {
    const { segments } = parseCommand("echo \\>&2 foo");
    expect(segments).toHaveLength(2);
    expect(segments[0].raw).toBe("echo \\>");
    expect(segments[1].raw).toBe("2 foo");
  });

  it("does not split redirect after literal backslash", () => {
    const { segments } = parseCommand("echo \\\\\>&2");
    expect(segments).toHaveLength(1);
  });

  it("does not split an escaped semicolon", () => {
    const { segments } = parseCommand("find . -name x -exec rm {} \\;");
    expect(segments).toHaveLength(1);
    expect(segments[0].raw.endsWith("\\;")).toBe(true);
  });

  it("does not split an escaped ampersand", () => {
    const { segments } = parseCommand("echo a\\&b");
    expect(segments).toHaveLength(1);
  });

  it("does not split a backslash line continuation", () => {
    const { segments } = parseCommand("echo a \\\nb");
    expect(segments).toHaveLength(1);
  });
});

describe("substitution regions", () => {
  it("decomposes a command substitution into inner segments", () => {
    const { segments, unresolved } = parseCommand("echo $(sudo x)");
    expect(segments).toHaveLength(2);
    expect(segments[0].raw).toBe("echo $(sudo x)");
    expect(segments[1].raw).toBe("sudo x");
    expect(unresolved).toHaveLength(0);
  });

  it("decomposes a substitution containing separators", () => {
    const { segments } = parseCommand("echo $(ls | wc)");
    expect(segments).toHaveLength(3);
    expect(segments[0].raw).toBe("echo $(ls | wc)");
    expect(segments[1].commandWord).toBe("ls");
    expect(segments[2].commandWord).toBe("wc");
  });

  it("decomposes a backtick substitution", () => {
    const { segments } = parseCommand("echo `sudo x`");
    expect(segments).toHaveLength(2);
    expect(segments[1].raw).toBe("sudo x");
  });

  it("decomposes a process substitution", () => {
    const { segments } = parseCommand("diff <(sort a) b");
    expect(segments).toHaveLength(2);
    expect(segments[0].raw).toBe("diff <(sort a) b");
    expect(segments[1].raw).toBe("sort a");
  });

  it("decomposes a nested substitution", () => {
    const { segments } = parseCommand("echo $(a $(b))");
    expect(segments).toHaveLength(3);
    expect(segments[1].raw).toBe("a $(b)");
    expect(segments[2].raw).toBe("b");
  });

  it("does not close a region with a quoted paren", () => {
    const { segments, unresolved } = parseCommand('echo $(echo ")")');
    expect(unresolved).toHaveLength(0);
    expect(segments).toHaveLength(2);
    expect(segments[0].raw).toBe('echo $(echo ")")');
    expect(segments[1].commandWord).toBe("echo");
  });

  it("reports an unterminated substitution as unresolved", () => {
    const { unresolved } = parseCommand("echo $(x");
    expect(unresolved.length).toBeGreaterThan(0);
  });

  it("treats $(( )) arithmetic as an atomic literal", () => {
    const { segments, unresolved } = parseCommand("echo $((1+2))");
    expect(segments).toHaveLength(1);
    expect(segments[0].raw).toBe("echo $((1+2))");
    expect(unresolved).toHaveLength(0);
  });

  it("recurses into arithmetic expansion containing command substitution", () => {
    const { segments } = parseCommand("echo $(( $(sudo ls) ))");
    expect(segments).toHaveLength(2);
    expect(segments[0].raw).toBe("echo $(( $(sudo ls) ))");
    expect(segments[0].commandWord).toBe("echo");
    expect(segments[1].raw).toBe("sudo ls");
    expect(segments[1].commandWord).toBe("sudo");
  });

  it("ignores substitution inside single quotes", () => {
    const { segments, unresolved } = parseCommand("echo '$(sudo x)'");
    expect(segments).toHaveLength(1);
    expect(unresolved).toHaveLength(0);
  });

  it("decomposes substitution inside double quotes", () => {
    const { segments } = parseCommand('echo "$(sudo x)"');
    expect(segments).toHaveLength(2);
    expect(segments[1].raw).toBe("sudo x");
  });

  it("does not flag heredocs with a plain delimiter", () => {
    const { segments, unresolved } = parseCommand("cat <<EOF\nhello\nEOF");
    expect(unresolved).toHaveLength(0);
    expect(segments).toHaveLength(1);
    expect(segments[0].raw).toBe("cat <<EOF");
  });

  it("does not flag herestrings", () => {
    const { segments, unresolved } = parseCommand('cat <<< "x"');
    expect(unresolved).toHaveLength(0);
    expect(segments).toHaveLength(1);
  });

  it("treats $'...' as a quoted region", () => {
    const { segments, unresolved } = parseCommand("echo $'hello\\nworld'");
    expect(segments).toHaveLength(1);
    expect(segments[0].raw).toBe("echo $'hello\\nworld'");
    expect(unresolved).toHaveLength(0);
  });

  it("does not split on newline inside $'...'", () => {
    const { segments, unresolved } = parseCommand("echo $'a\\nb'; ls");
    expect(segments).toHaveLength(2);
    expect(segments[0].raw).toBe("echo $'a\\nb'");
    expect(segments[1].raw).toBe("ls");
    expect(unresolved).toHaveLength(0);
  });

  it("reports unterminated $'...' as unresolved", () => {
    const { segments, unresolved } = parseCommand("echo $'hello");
    expect(segments.length).toBeGreaterThanOrEqual(0);
    expect(unresolved.length).toBeGreaterThan(0);
    expect(unresolved[0]).toContain("$'");
  });

  it("recurses into arithmetic expansion containing backticks", () => {
    const { segments } = parseCommand("echo $(( 1 + `ls` ))");
    expect(segments).toHaveLength(2);
    expect(segments[0].raw).toBe("echo $(( 1 + `ls` ))");
    expect(segments[1].raw).toBe("ls");
  });

  it("reports unterminated arithmetic expansion", () => {
    const { segments, unresolved } = parseCommand("echo $((1+2");
    expect(segments.length).toBeGreaterThanOrEqual(0);
    expect(unresolved.length).toBeGreaterThan(0);
    expect(unresolved[0]).toContain("$(( )");
  });

  it("reports an unterminated backtick substitution", () => {
    const { segments, unresolved } = parseCommand("echo `sudo x");
    expect(segments.length).toBeGreaterThanOrEqual(0);
    expect(unresolved.length).toBeGreaterThan(0);
    expect(unresolved[0]).toContain("backtick");
  });

  it("decomposes an output process substitution >(...)", () => {
    const { segments } = parseCommand("sort >(wc)");
    expect(segments).toHaveLength(2);
    expect(segments[0].raw).toBe("sort >(wc)");
    expect(segments[1].raw).toBe("wc");
  });

  it("reports unterminated process substitution", () => {
    const { segments, unresolved } = parseCommand("echo <(x");
    expect(segments.length).toBeGreaterThanOrEqual(0);
    expect(unresolved.length).toBeGreaterThan(0);
    expect(unresolved[0]).toContain("process substitution");
  });

  it("reports excessive nesting as unresolved", () => {
    const deep = `${"$(".repeat(10)}x${")".repeat(10)}`;
    const { unresolved } = parseCommand(deep);
    expect(unresolved.length).toBeGreaterThan(0);
  });
});
