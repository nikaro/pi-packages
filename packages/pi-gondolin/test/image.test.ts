import { describe, expect, it } from "vitest";
import { getDocsPath, getExamplesPath, getReadmePath } from "@earendil-works/pi-coding-agent";
import { resolveImageSelector, resolveRegistryUrl, rewriteSystemPromptForGuest } from "../index.ts";

describe("resolveImageSelector", () => {
  it("prefers PI_GONDOLIN_IMAGE over the setting", () => {
    expect(
      resolveImageSelector(
        { PI_GONDOLIN_IMAGE: "env-image:1" },
        { gondolinImage: "settings-image:2" },
      ),
    ).toBe("env-image:1");
  });

  it("falls back to the gondolinImage setting", () => {
    expect(resolveImageSelector({}, { gondolinImage: "settings-image:2" })).toBe(
      "settings-image:2",
    );
  });

  it("ignores blank values", () => {
    expect(
      resolveImageSelector({ PI_GONDOLIN_IMAGE: "  " }, { gondolinImage: " " }),
    ).toBeUndefined();
    expect(resolveImageSelector({}, { gondolinImage: 42 })).toBeUndefined();
  });

  it("returns undefined when neither is set, letting Gondolin's default apply", () => {
    expect(resolveImageSelector({}, {})).toBeUndefined();
  });
});

describe("resolveRegistryUrl", () => {
  it("prefers PI_GONDOLIN_IMAGE_REGISTRY_URL over the setting", () => {
    expect(
      resolveRegistryUrl(
        { PI_GONDOLIN_IMAGE_REGISTRY_URL: "https://example.com/env.json" },
        { gondolinImageRegistryUrl: "https://example.com/settings.json" },
      ),
    ).toBe("https://example.com/env.json");
  });

  it("falls back to the gondolinImageRegistryUrl setting", () => {
    expect(
      resolveRegistryUrl({}, { gondolinImageRegistryUrl: "https://example.com/settings.json" }),
    ).toBe("https://example.com/settings.json");
  });

  it("ignores blank and non-string values", () => {
    expect(
      resolveRegistryUrl(
        { PI_GONDOLIN_IMAGE_REGISTRY_URL: " " },
        { gondolinImageRegistryUrl: " " },
      ),
    ).toBeUndefined();
    expect(resolveRegistryUrl({}, { gondolinImageRegistryUrl: 42 })).toBeUndefined();
    expect(resolveRegistryUrl({}, {})).toBeUndefined();
  });
});

describe("rewriteSystemPromptForGuest", () => {
  it("rewrites the cwd line and the host doc paths to guest paths", () => {
    const prompt = [
      "Some preamble",
      `Current working directory: /home/user/project`,
      "Pi documentation:",
      `- Main documentation: ${getReadmePath()}`,
      `- Additional docs: ${getDocsPath()}`,
      `- Examples: ${getExamplesPath()}`,
    ].join("\n");
    const out = rewriteSystemPromptForGuest(prompt, "/home/user/project");
    expect(out).toContain(
      "Current working directory: /workspace (Gondolin VM; host workspace mounted from /home/user/project)",
    );
    expect(out).toContain("- Main documentation: /pi/package/README.md");
    expect(out).toContain("- Additional docs: /pi/package/docs");
    expect(out).toContain("- Examples: /pi/package/examples");
    expect(out).not.toContain(getDocsPath());
  });

  it("appends the cwd line when the prompt does not carry one", () => {
    const out = rewriteSystemPromptForGuest("hello", "/home/user/project");
    expect(out).toContain("hello\n\nCurrent working directory: /workspace");
  });
});
