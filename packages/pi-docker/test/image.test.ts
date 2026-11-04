import { describe, expect, it } from "vitest";
import { DEFAULT_IMAGE, resolveImage, rewriteSystemPromptForContainer } from "../index.ts";

describe("resolveImage", () => {
  it("prefers PI_DOCKER_IMAGE over the setting", () => {
    expect(
      resolveImage({ PI_DOCKER_IMAGE: "env-image:1" }, { dockerImage: "settings-image:2" }),
    ).toBe("env-image:1");
  });

  it("falls back to the dockerImage setting", () => {
    expect(resolveImage({}, { dockerImage: "settings-image:2" })).toBe("settings-image:2");
  });

  it("ignores blank and non-string values", () => {
    expect(resolveImage({ PI_DOCKER_IMAGE: "  " }, { dockerImage: " " })).toBe(DEFAULT_IMAGE);
    expect(resolveImage({}, { dockerImage: 42 })).toBe(DEFAULT_IMAGE);
  });

  it("falls back to the default image", () => {
    expect(resolveImage({}, {})).toBe(DEFAULT_IMAGE);
  });
});

describe("rewriteSystemPromptForContainer", () => {
  it("rewrites the cwd line to the container workspace", () => {
    const prompt = ["Some preamble", "Current working directory: /home/user/project"].join("\n");
    const out = rewriteSystemPromptForContainer(prompt, "/home/user/project");
    expect(out).toContain(
      "Current working directory: /workspace (Docker container; host workspace mounted from /home/user/project)",
    );
    expect(out).not.toContain("Current working directory: /home/user/project\n");
  });

  it("appends the cwd line when the prompt does not carry one", () => {
    const out = rewriteSystemPromptForContainer("hello", "/home/user/project");
    expect(out).toContain("hello\n\nCurrent working directory: /workspace");
  });
});
