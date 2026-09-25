import assert from "node:assert/strict";
import test from "node:test";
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

test("paints header accent, value plain, reason muted, hint muted", () => {
  const lines = dialog(() => {})
    .render(80)
    .join("\n");
  assert.ok(lines.includes("accent(Permission gate: bash)"));
  assert.ok(lines.includes("  rm -rf .tmp\n"));
  assert.ok(lines.includes("muted(  matched rule 'rm *')"));
  assert.ok(lines.includes("muted(↑/↓ move · enter confirm · esc deny)"));
});

test("frames the ask with borders", () => {
  const lines = dialog(() => {}).render(40);
  assert.equal(lines[0], lines[lines.length - 1]);
  assert.ok(lines[0].length > 0);
});

test("selected option is highlighted, options navigate", () => {
  const d = dialog(() => {});
  assert.ok(d.render(80).join("\n").includes("accent(▶ Allow)"));
  d.handleInput("\x1b[B"); // down
  const lines = d.render(80).join("\n");
  assert.ok(lines.includes("accent(▶ Deny)"));
  assert.ok(!lines.includes("accent(▶ Allow)"));
});

test("enter resolves the highlighted choice, escape resolves undefined", () => {
  const seen: (AskChoice | undefined)[] = [];
  const d = dialog((choice) => seen.push(choice));
  d.handleInput("\r"); // enter → Allow
  d.handleInput("\x1b[B"); // down
  d.handleInput("\x1b[B"); // down
  d.handleInput("\r"); // enter → Deny with reason…
  d.handleInput("\x1b"); // escape
  assert.deepEqual(seen, ["allow", "deny-reason", undefined]);
});

test("long value lines hard-wrap at the render width", () => {
  const d = new AskDialog(
    theme,
    { surface: "bash", value: "a".repeat(100) },
    () => {},
    () => {},
  );
  const lines = d.render(40);
  const body = lines.filter((line) => line.includes("a"));
  assert.ok(body.length >= 3);
  for (const line of body) {
    assert.ok(line.length <= 40);
  }
});
