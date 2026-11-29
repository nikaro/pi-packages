import { readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { DEFAULT_MAX_LINES } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { finalize } from "../result.ts";

describe("finalize", () => {
  it("returns short text unchanged", async () => {
    const result = await finalize("# Title\n\nSome text.\n");
    expect(result).toEqual({ markdown: "# Title\n\nSome text.\n", truncated: false });
  });

  it("cuts long text head-first and keeps the full text in a temp file", async () => {
    const lines = Array.from({ length: DEFAULT_MAX_LINES + 50 }, (_, i) => `line ${i}`);
    const result = await finalize(lines.join("\n"));
    try {
      expect(result.truncated).toBe(true);
      expect(result.fullOutputPath).toBeDefined();
      expect(result.markdown).toContain("Output truncated: showing");
      expect(result.markdown).toContain(`Full output saved to: ${result.fullOutputPath}`);
      expect(result.markdown.startsWith("line 0\nline 1\n")).toBe(true);
      expect(result.markdown).not.toContain(`line ${DEFAULT_MAX_LINES + 49}\n`);
      expect(await readFile(result.fullOutputPath!, "utf8")).toBe(lines.join("\n"));
    } finally {
      await rm(dirname(result.fullOutputPath!), { recursive: true, force: true });
    }
  });
});
