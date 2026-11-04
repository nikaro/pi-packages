import { describe, expect, it } from "vitest";
import { vmStatusText } from "../index.ts";

describe("vmStatusText", () => {
  it("shows a green closed lock with the short VM id", () => {
    expect(vmStatusText("abcdef1234567890")).toBe("\x1b[32m\uf023 abcdef12\x1b[39m");
  });

  it("truncates long ids to 8 chars", () => {
    expect(vmStatusText("abcdefghijklmnop")).toContain("abcdefgh");
    expect(vmStatusText("abcdefghijklmnop")).not.toContain("abcdefghi");
  });
});
