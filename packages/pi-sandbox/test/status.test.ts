import { describe, expect, it } from "vitest";
import { statusText } from "../src/extension.ts";

describe("statusText", () => {
  it("shows a green closed lock while the sandbox is on", () => {
    expect(statusText(true)).toBe("\x1b[32m\uf023 sandboxed\x1b[39m");
  });

  it("shows a red open lock while the sandbox is off", () => {
    expect(statusText(false)).toBe("\x1b[31m\uf09c unsandboxed\x1b[39m");
  });
});
