import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import webTools from "../index.ts";

describe("webTools integration", () => {
  let api: {
    on: ReturnType<typeof vi.fn>;
    registerTool: ReturnType<typeof vi.fn>;
    registerCommand: ReturnType<typeof vi.fn>;
  };
  let registered = new Map<string, ReturnType<typeof vi.fn>>();

  beforeEach(() => {
    registered = new Map();
    api = {
      on: vi.fn(),
      registerTool: vi.fn((def) => {
        registered.set(def.name, def);
      }),
      registerCommand: vi.fn(),
    };
    webTools(api as unknown as ExtensionAPI);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("registers web_fetch, web_search and session_shutdown", () => {
    expect(registered.has("web_fetch")).toBe(true);
    expect(registered.has("web_search")).toBe(true);
    expect(registered.has("session_shutdown")).toBe(true);
  });

  it("subscribes to session_shutdown", () => {
    expect(api.on).toHaveBeenCalledWith("session_shutdown", expect.any(Function));
  });
});
