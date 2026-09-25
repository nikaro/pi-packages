import { describe, expect, it } from "vitest";
import { type AskChoice, AskDialog, type DialogTheme } from "../ask-dialog.ts";

const theme: DialogTheme = { fg: (color, text) => `${color}(${text})` };

function dialog(done: (choice: AskChoice | undefined) => void): AskDialog {
  return new AskDialog(
    theme,
    { surface: "bash", value: "rm -rf .tmp", reason: "matched rule 'rm *'" },
    done,
    () => {},
  );
}

describe("AskDialog", () => {
  it("paints header accent, value plain, reason muted, hint muted", () => {
    const lines = dialog(() => {})
      .render(80)
      .join("\n");
    expect(lines).toContain("accent(Permission gate: bash)");
    expect(lines).toContain("  rm -rf .tmp\n");
    expect(lines).toContain("muted(  matched rule 'rm *')");
    expect(lines).toContain("muted(↑/↓ move · enter confirm · esc deny)");
  });

  it("frames the ask with borders", () => {
    const lines = dialog(() => {}).render(40);
    expect(lines[0]).toBe(lines[lines.length - 1]);
    expect(lines[0].length).toBeGreaterThan(0);
  });

  it("highlights the selected option and navigates with arrow keys", () => {
    const d = dialog(() => {});
    expect(d.render(80).join("\n")).toContain("accent(▶ Allow)");
    d.handleInput("\x1b[B"); // down
    const lines = d.render(80).join("\n");
    expect(lines).toContain("accent(▶ Deny)");
    expect(lines).not.toContain("accent(▶ Allow)");
  });

  it("resolves the highlighted choice on enter and undefined on escape", () => {
    const seen: (AskChoice | undefined)[] = [];
    const d = dialog((choice) => seen.push(choice));
    d.handleInput("\r"); // enter → Allow
    d.handleInput("\x1b[B"); // down
    d.handleInput("\x1b[B"); // down
    d.handleInput("\r"); // enter → Deny with reason
    d.handleInput("\x1b"); // escape
    expect(seen).toEqual(["allow", "deny-reason", undefined]);
  });

  it("navigates up with arrow and k keys", () => {
    const d = dialog(() => {});
    d.handleInput("\x1b[B"); // down → Deny
    d.handleInput("\x1b[B"); // down → Deny with reason
    expect(d.render(80).join("\n")).toContain("accent(▶ Deny with reason");
    d.handleInput("\x1b[A"); // up → Deny
    expect(d.render(80).join("\n")).toContain("accent(▶ Deny)");
    d.handleInput("k"); // vim up → Allow
    expect(d.render(80).join("\n")).toContain("accent(▶ Allow)");
  });

  it("ignores unrecognized keys", () => {
    let renderCount = 0;
    const d = new AskDialog(
      theme,
      { surface: "bash", value: "ls" },
      () => {},
      () => renderCount++,
    );
    const before = d.render(80).join("\n");
    d.handleInput("x");
    expect(d.render(80).join("\n")).toBe(before);
    expect(renderCount).toBe(0);
  });

  it("hard-wraps long value lines at the render width", () => {
    const d = new AskDialog(
      theme,
      { surface: "bash", value: "a".repeat(100) },
      () => {},
      () => {},
    );
    const lines = d.render(40);
    const body = lines.filter((line) => line.includes("a"));
    expect(body.length).toBeGreaterThanOrEqual(3);
    for (const line of body) {
      expect(line.length).toBeLessThanOrEqual(40);
    }
  });
});
