import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import containerExtension from "../index.ts";

/** Minimal ExtensionAPI covering what the extension factory touches at load. */
function makeFakePi() {
  const registered: Array<{ name: string; defaultActive?: boolean }> = [];
  const pi = {
    on: vi.fn(),
    registerTool: vi.fn((tool: { name: string; defaultActive?: boolean }) => {
      registered.push(tool);
    }),
    registerCommand: vi.fn(),
  } as unknown as ExtensionAPI;
  return { pi, registered };
}

describe("tool registration", () => {
  it("registers the container-backed tools under pi's built-in names", () => {
    const { pi, registered } = makeFakePi();
    containerExtension(pi);
    expect(registered.map((tool) => tool.name)).toEqual([
      "bash",
      "read",
      "write",
      "edit",
      "ls",
      "find",
      "grep",
    ]);
  });

  it("registers ls, find, and grep as inactive until the selection enables them", () => {
    const { pi, registered } = makeFakePi();
    containerExtension(pi);
    const byName = new Map(registered.map((tool) => [tool.name, tool]));
    for (const name of ["ls", "find", "grep"]) {
      expect(byName.get(name)?.defaultActive).toBe(false);
    }
    // Default-enabled tools must not opt out of activation.
    for (const name of ["bash", "read", "write", "edit"]) {
      expect(byName.get(name)?.defaultActive).toBeUndefined();
    }
  });
});
