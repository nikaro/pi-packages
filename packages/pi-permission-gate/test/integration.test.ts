import assert from "node:assert";
import { describe, it } from "node:test";
import { compilePattern, matchPattern } from "../matcher.ts";
import { parseCommand } from "../parser.ts";

describe("integration: bash allows and denies", () => {
  it("allows ls when ls is in allowed list", () => {
    const { segments } = parseCommand("ls -la");
    assert.ok(segments.length > 0);
    assert.strictEqual(segments[0].raw, "ls -la");
    assert.ok(matchPattern(compilePattern("ls *"), segments[0].raw));
    // Literal "ls" also matches via prefix logic, so use a non-matching literal
    assert.ok(!matchPattern(compilePattern("cat"), segments[0].raw));
  });

  it("allows docker ps when docker ps is in allowed list", () => {
    const { segments } = parseCommand("docker ps");
    assert.ok(segments.length > 0);
    assert.strictEqual(segments[0].raw, "docker ps");
    assert.ok(matchPattern(compilePattern("docker ps *"), segments[0].raw));
    assert.ok(
      !matchPattern(compilePattern("docker ps *"), segments[0].commandWord),
    );
  });

  it("denies sudo even when compound", () => {
    const { segments } = parseCommand("echo hello && sudo ls");
    const sudoSeg = segments.find((s) => s.commandWord === "sudo");
    assert.ok(sudoSeg);
    assert.strictEqual(sudoSeg.raw, "sudo ls");
    assert.ok(matchPattern(compilePattern("sudo *"), sudoSeg.raw));
  });

  it("matches glob on compound commands", () => {
    const { segments } = parseCommand("git status && git diff");
    assert.strictEqual(segments.length, 2);
    assert.ok(matchPattern(compilePattern("git status *"), segments[0].raw));
    assert.ok(matchPattern(compilePattern("git diff *"), segments[1].raw));
  });
});

/**
 * Mirror of the gate's bash decision over parsed segments: last-match-wins per
 * segment (undefined falls to the bash catch-all ask), deny short-circuits,
 * unresolved syntax forces ask, allow only when every segment allowed.
 */
function decide(
  command: string,
  rules: [string, string][],
): "allow" | "deny" | "ask" {
  const { segments, unresolved } = parseCommand(command);
  let hasAsk = unresolved.length > 0;
  for (const segment of segments) {
    let state: string | undefined;
    for (const [pattern, s] of rules) {
      if (matchPattern(compilePattern(pattern), segment.raw)) state = s;
    }
    if (state === "deny") return "deny";
    if (state !== "allow") hasAsk = true;
  }
  return hasAsk ? "ask" : "allow";
}

describe("integration: substitution and separator verdicts", () => {
  it("denies substituted deny-listed command (was silent allow)", () => {
    const verdict = decide("echo $(sudo cat /etc/shadow)", [
      ["echo *", "allow"],
      ["sudo *", "deny"],
    ]);
    assert.strictEqual(verdict, "deny");
  });

  it("asks when substituted command is not allow-listed", () => {
    const verdict = decide("echo $(x)", [["echo *", "allow"]]);
    assert.strictEqual(verdict, "ask");
  });

  it("allows substitution when every level is allow-listed", () => {
    const verdict = decide("git log $(git branch)", [["git *", "allow"]]);
    assert.strictEqual(verdict, "allow");
  });

  it("background & no longer inherits the allow prefix", () => {
    assert.strictEqual(
      decide("sleep 10 & rm -rf /", [["sleep *", "allow"]]),
      "ask",
    );
    assert.strictEqual(
      decide("sleep 10 & sudo rm -rf /", [
        ["sleep *", "allow"],
        ["sudo *", "deny"],
      ]),
      "deny",
    );
  });

  it("newline no longer inherits the allow prefix", () => {
    assert.strictEqual(decide("ls \nrm -rf /", [["ls", "allow"]]), "ask");
  });

  it("heredoc forces ask", () => {
    assert.strictEqual(
      decide("cat <<EOF\nbody\nEOF", [["cat *", "allow"]]),
      "ask",
    );
  });

  it("unbalanced substitution forces ask", () => {
    assert.strictEqual(decide("echo $(x", [["echo *", "allow"]]), "ask");
  });

  it("benign commands still evaluate as allow", () => {
    assert.strictEqual(
      decide("foo 2>&1 | bar", [
        ["foo *", "allow"],
        ["bar *", "allow"],
      ]),
      "allow",
    );
    assert.strictEqual(decide("foo &>log", [["foo *", "allow"]]), "allow");
    assert.strictEqual(decide("echo $((1+1))", [["echo *", "allow"]]), "allow");
  });
});
