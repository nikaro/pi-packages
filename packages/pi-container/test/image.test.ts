import { describe, expect, it } from "vitest";
import {
  DEFAULT_IMAGE,
  DEFAULT_RUNTIME,
  resolveImage,
  resolveRuntime,
  rewriteSystemPromptForContainer,
} from "../index.ts";

describe("resolveImage", () => {
  it("prefers PI_CONTAINER_IMAGE over the setting", () => {
    expect(
      resolveImage({ PI_CONTAINER_IMAGE: "env-image:1" }, { containerImage: "settings-image:2" }),
    ).toBe("env-image:1");
  });

  it("falls back to the containerImage setting", () => {
    expect(resolveImage({}, { containerImage: "settings-image:2" })).toBe("settings-image:2");
  });

  it("ignores blank and non-string values", () => {
    expect(resolveImage({ PI_CONTAINER_IMAGE: "  " }, { containerImage: " " })).toBe(DEFAULT_IMAGE);
    expect(resolveImage({}, { containerImage: 42 })).toBe(DEFAULT_IMAGE);
  });

  it("falls back to the default image", () => {
    expect(resolveImage({}, {})).toBe(DEFAULT_IMAGE);
  });
});

describe("resolveRuntime", () => {
  it("prefers PI_CONTAINER_RUNTIME over the setting", () => {
    expect(
      resolveRuntime({ PI_CONTAINER_RUNTIME: "docker" }, { containerRuntime: "container" }),
    ).toBe("docker");
  });

  it("falls back to the containerRuntime setting", () => {
    expect(resolveRuntime({}, { containerRuntime: "docker" })).toBe("docker");
  });

  it("is case-insensitive and ignores surrounding blanks", () => {
    expect(resolveRuntime({ PI_CONTAINER_RUNTIME: " Docker " }, {})).toBe("docker");
  });

  it("falls back to the default runtime for unknown values", () => {
    expect(resolveRuntime({ PI_CONTAINER_RUNTIME: "podman" }, {})).toBe(DEFAULT_RUNTIME);
    expect(resolveRuntime({}, { containerRuntime: 42 })).toBe(DEFAULT_RUNTIME);
    expect(resolveRuntime({}, {})).toBe(DEFAULT_RUNTIME);
  });
});

describe("rewriteSystemPromptForContainer", () => {
  it("rewrites the cwd line to the container workspace", () => {
    const prompt = ["Some preamble", "Current working directory: /home/user/project"].join("\n");
    const out = rewriteSystemPromptForContainer(prompt, "/home/user/project");
    expect(out).toContain(
      "Current working directory: /workspace (container runtime; host workspace mounted from /home/user/project)",
    );
    expect(out).not.toContain("Current working directory: /home/user/project\n");
  });

  it("appends the cwd line when the prompt does not carry one", () => {
    const out = rewriteSystemPromptForContainer("hello", "/home/user/project");
    expect(out).toContain("hello\n\nCurrent working directory: /workspace");
  });

  it("rewrites pi package doc paths to the read-only package mount", () => {
    const prompt = [
      "Docs: /opt/pi/package/README.md and /opt/pi/package/docs/extensions.md",
      "Examples: /opt/pi/package/examples",
      "Unrelated: /opt/pi/package/other",
    ].join("\n");
    const out = rewriteSystemPromptForContainer(prompt, "/home/user/project", "/opt/pi/package");
    expect(out).toContain("Docs: /pi/package/README.md and /pi/package/docs/extensions.md");
    expect(out).toContain("Examples: /pi/package/examples");
    expect(out).toContain("Unrelated: /opt/pi/package/other");
    expect(out).not.toContain("/opt/pi/package/README.md");
  });

  it("leaves doc paths alone when no package dir is known", () => {
    const out = rewriteSystemPromptForContainer("docs: /opt/pi/package/docs", "/p");
    expect(out).toContain("/opt/pi/package/docs");
  });
});
