import { describe, expect, it } from "vitest";
import { splitBase64Chunks } from "../src/ops.ts";

describe("splitBase64Chunks", () => {
  it("splits into aligned, rejoinable pieces", () => {
    const value = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo="; // 36 chars, valid base64
    const chunks = splitBase64Chunks(value, 16);
    expect(chunks.length).toBe(3);
    expect(chunks.join("")).toBe(value);
    for (const chunk of chunks) expect(chunk.length % 4).toBe(0);
  });

  it("returns one chunk for small values", () => {
    expect(splitBase64Chunks("YWJj", 24_000)).toEqual(["YWJj"]);
  });

  it("returns a single empty chunk for empty content", () => {
    expect(splitBase64Chunks("", 24_000)).toEqual([""]);
  });
});
