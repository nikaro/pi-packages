import { describe, expect, it } from "vitest";
import { compilePattern, matchPattern } from "../matcher.ts";
import { parseCommand } from "../parser.ts";

describe("integration: bash allows and denies", () => {
  it("allows ls when ls is in the allowed list", () => {
    const { segments } = parseCommand("ls -la");
    expect(segments.length).toBeGreaterThan(0);
    expect(segments[0].raw).toBe("ls -la");
    expect(matchPattern(compilePattern("ls *"), segments[0].raw)).toBe(true);
    // Literal "ls" also matches via prefix logic, so use a non-matching literal
    expect(matchPattern(compilePattern("cat"), segments[0].raw)).toBe(false);
  });

  it("allows docker ps when docker ps is in the allowed list", () => {
    const { segments } = parseCommand("docker ps");
    expect(segments.length).toBeGreaterThan(0);
    expect(segments[0].raw).toBe("docker ps");
    expect(matchPattern(compilePattern("docker ps *"), segments[0].raw)).toBe(true);
    expect(matchPattern(compilePattern("docker ps *"), segments[0].commandWord)).toBe(false);
  });

  it("denies sudo even when compound", () => {
    const { segments } = parseCommand("echo hello && sudo ls");
    const sudoSeg = segments.find((s) => s.commandWord === "sudo");
    expect(sudoSeg).toBeTruthy();
    expect(sudoSeg!.raw).toBe("sudo ls");
    expect(matchPattern(compilePattern("sudo *"), sudoSeg!.raw)).toBe(true);
  });

  it("matches a glob on compound commands", () => {
    const { segments } = parseCommand("git status && git diff");
    expect(segments).toHaveLength(2);
    expect(matchPattern(compilePattern("git status *"), segments[0].raw)).toBe(true);
    expect(matchPattern(compilePattern("git diff *"), segments[1].raw)).toBe(true);
  });
});

/**
 * Mirror of the gate's bash decision over parsed segments: last-match-wins per
 * segment (undefined falls to the bash catch-all ask), deny short-circuits,
 * unresolved syntax forces ask, allow only when every segment allowed.
 */
function decide(command: string, rules: [string, string][]): "allow" | "deny" | "ask" {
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
  it("denies a substituted deny-listed command", () => {
    const verdict = decide("echo $(sudo cat /etc/shadow)", [
      ["echo *", "allow"],
      ["sudo *", "deny"],
    ]);
    expect(verdict).toBe("deny");
  });

  it("asks when a substituted command is not allow-listed", () => {
    const verdict = decide("echo $(x)", [["echo *", "allow"]]);
    expect(verdict).toBe("ask");
  });

  it("allows substitution when every level is allow-listed", () => {
    const verdict = decide("git log $(git branch)", [["git *", "allow"]]);
    expect(verdict).toBe("allow");
  });

  it("does not let background & inherit the allow prefix", () => {
    expect(decide("sleep 10 & rm -rf /", [["sleep *", "allow"]])).toBe("ask");
    expect(
      decide("sleep 10 & sudo rm -rf /", [
        ["sleep *", "allow"],
        ["sudo *", "deny"],
      ]),
    ).toBe("deny");
  });

  it("does not let newline inherit the allow prefix", () => {
    expect(decide("ls \nrm -rf /", [["ls", "allow"]])).toBe("ask");
  });

  it("allows a heredoc when the command is allow-listed", () => {
    expect(decide("cat <<EOF\nbody\nEOF", [["cat *", "allow"]])).toBe("allow");
  });

  it("denies a deny-listed substitution in an unquoted heredoc body", () => {
    expect(
      decide("cat <<EOF\n$(sudo rm x)\nEOF", [
        ["cat *", "allow"],
        ["sudo *", "deny"],
      ]),
    ).toBe("deny");
  });

  it("forces ask on a computed heredoc delimiter", () => {
    expect(decide("cat <<$D\nbody\nEOF", [["cat *", "allow"]])).toBe("ask");
  });

  it("forces ask on unbalanced substitution", () => {
    expect(decide("echo $(x", [["echo *", "allow"]])).toBe("ask");
  });

  it("still evaluates benign commands as allow", () => {
    expect(
      decide("foo 2>&1 | bar", [
        ["foo *", "allow"],
        ["bar *", "allow"],
      ]),
    ).toBe("allow");
    expect(decide("foo &>log", [["foo *", "allow"]])).toBe("allow");
    expect(decide("echo $((1+1))", [["echo *", "allow"]])).toBe("allow");
  });
});
