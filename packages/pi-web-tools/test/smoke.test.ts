import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import webTools from "../index.ts";

describe("extension factory", () => {
  it("registers without touching the session", () => {
    const pi = {
      on: () => () => {},
      registerTool: () => {},
      registerCommand: () => {},
    } as unknown as ExtensionAPI;
    expect(() => webTools(pi)).not.toThrow();
  });
});
