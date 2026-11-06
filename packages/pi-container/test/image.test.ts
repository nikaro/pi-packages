import { describe, expect, it } from "vitest";
import { DEFAULT_IMAGE, DEFAULT_RUNTIME, resolveImage, resolveMounts } from "../src/env.ts";
import { CONTAINER_SANDBOX_EVENT, parseContainerMount, resolveRuntime } from "../src/runtime.ts";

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

describe("resolveMounts", () => {
  it("prefers PI_CONTAINER_MOUNTS (comma-separated) over the setting", () => {
    expect(
      resolveMounts(
        { PI_CONTAINER_MOUNTS: "/host/a:/a:ro, /host/b:/b" },
        { containerMounts: ["/host/c:/c"] },
      ),
    ).toEqual(["/host/a:/a:ro", "/host/b:/b"]);
  });

  it("falls back to the containerMounts setting", () => {
    expect(resolveMounts({}, { containerMounts: [" /host/d:/d"] })).toEqual(["/host/d:/d"]);
  });

  it("ignores non-string and blank entries", () => {
    expect(resolveMounts({}, { containerMounts: [42, "", "  ", "/host/e:/e", null] })).toEqual([
      "/host/e:/e",
    ]);
  });

  it("defaults to no mounts", () => {
    expect(resolveMounts({}, {})).toEqual([]);
  });
});

describe("parseContainerMount", () => {
  it("parses a plain host:guest mount as writable", () => {
    expect(parseContainerMount("/host/ws:/workspace")).toEqual({
      guest: "/workspace",
      readOnly: false,
    });
  });

  it("parses a read-only mount", () => {
    expect(parseContainerMount("/host/skills:/pi/skills:ro")).toEqual({
      guest: "/pi/skills",
      readOnly: true,
    });
  });

  it("treats opts without ro as writable", () => {
    expect(parseContainerMount("/host/a:/a:rw,z")).toEqual({ guest: "/a", readOnly: false });
  });

  it("falls back to the whole string when there is no guest part", () => {
    expect(parseContainerMount("/host/only")).toEqual({ guest: "/host/only", readOnly: false });
  });

  it("exposes the sandbox event name other extensions listen on", () => {
    expect(CONTAINER_SANDBOX_EVENT).toBe("container:sandbox");
  });
});
