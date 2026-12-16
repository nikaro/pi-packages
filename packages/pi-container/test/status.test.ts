import { describe, expect, it } from "vitest";
import { containerStatusText, isStaleMachineError } from "../src/runtime.ts";

describe("containerStatusText", () => {
  it("shows a green closed lock with the machine name", () => {
    expect(containerStatusText("pi-container-abcdef12")).toBe(
      "\x1b[32m\uf023 pi-container-abcdef12\x1b[39m",
    );
  });
});

describe("isStaleMachineError", () => {
  it("detects SmolError codes for a machine that went away", () => {
    for (const code of [
      "INTERRUPTED",
      "MACHINE_INTERRUPTED",
      "CONNECTION",
      "INVALID_STATE",
      "CONFLICT",
    ]) {
      expect(isStaleMachineError(Object.assign(new Error("boom"), { code }))).toBe(true);
    }
  });

  it("ignores command failures and non-SDK errors", () => {
    expect(isStaleMachineError(new Error("cat: can't open 'missing.txt': No such file"))).toBe(
      false,
    );
    expect(isStaleMachineError(Object.assign(new Error("boom"), { code: "NOT_FOUND" }))).toBe(
      false,
    );
    expect(isStaleMachineError("not an error object")).toBe(false);
    expect(isStaleMachineError(null)).toBe(false);
    expect(isStaleMachineError({ code: 42 })).toBe(false);
  });
});
