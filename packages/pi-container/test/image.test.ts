import { describe, expect, it } from "vitest";
import { resolveImageOverride, resolveMounts } from "../src/env.ts";
import { CONTAINER_SANDBOX_EVENT, parseContainerMount } from "../src/runtime.ts";

describe("resolveImageOverride", () => {
  it("prefers PI_CONTAINER_IMAGE over the config file", () => {
    expect(
      resolveImageOverride({ PI_CONTAINER_IMAGE: "env-image:1" }, { image: "file-image:2" }),
    ).toBe("env-image:1");
  });

  it("falls back to the image key in the config file", () => {
    expect(resolveImageOverride({}, { image: "file-image:2" })).toBe("file-image:2");
  });

  it("ignores blank values", () => {
    expect(resolveImageOverride({ PI_CONTAINER_IMAGE: "  " }, { image: " " })).toBeUndefined();
  });

  it("is undefined when neither is set, leaving the default Smolfile's image", () => {
    expect(resolveImageOverride({}, {})).toBeUndefined();
  });
});

describe("resolveMounts", () => {
  it("prefers PI_CONTAINER_MOUNTS (comma-separated) over the config file", () => {
    expect(
      resolveMounts(
        { PI_CONTAINER_MOUNTS: "/host/a:/a:ro, /host/b:/b" },
        { mounts: ["/host/c:/c"] },
      ),
    ).toEqual(["/host/a:/a:ro", "/host/b:/b"]);
  });

  it("falls back to the mounts key in the config file", () => {
    expect(resolveMounts({}, { mounts: [" /host/d:/d"] })).toEqual(["/host/d:/d"]);
  });

  it("ignores non-string and blank entries", () => {
    expect(resolveMounts({}, { mounts: [42, "", "  ", "/host/e:/e", null] as string[] })).toEqual([
      "/host/e:/e",
    ]);
  });

  it("defaults to no mounts", () => {
    expect(resolveMounts({}, {})).toEqual([]);
  });
});

describe("parseContainerMount", () => {
  it("parses a plain host:guest mount as writable", () => {
    expect(parseContainerMount("/host/ws:/guest/ws")).toEqual({
      host: "/host/ws",
      guest: "/guest/ws",
      readOnly: false,
    });
  });

  it("parses a read-only mount", () => {
    expect(parseContainerMount("/host/skills:/pi/skills:ro")).toEqual({
      host: "/host/skills",
      guest: "/pi/skills",
      readOnly: true,
    });
  });

  it("treats opts without ro as writable", () => {
    expect(parseContainerMount("/host/a:/a:rw,z")).toEqual({
      host: "/host/a",
      guest: "/a",
      readOnly: false,
    });
  });

  it("falls back to the whole string when there is no guest part", () => {
    expect(parseContainerMount("/host/only")).toEqual({
      host: "/host/only",
      guest: "/host/only",
      readOnly: false,
    });
  });

  it("exposes the sandbox event name other extensions listen on", () => {
    expect(CONTAINER_SANDBOX_EVENT).toBe("container:sandbox");
  });
});
