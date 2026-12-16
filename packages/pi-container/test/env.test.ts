import { describe, expect, it } from "vitest";
import {
  forwardedEnvValues,
  resolveForwardedEnv,
  resolveSmolfile,
  tmpDirMount,
} from "../src/env.ts";

describe("resolveForwardedEnv", () => {
  it("defaults to an empty list", () => {
    expect(resolveForwardedEnv({}, {})).toEqual([]);
  });

  it("reads names from config.env", () => {
    expect(resolveForwardedEnv({}, { env: ["FOO", "BAR"] })).toEqual(["FOO", "BAR"]);
  });

  it("reads comma-separated names from PI_CONTAINER_ENV", () => {
    expect(resolveForwardedEnv({ PI_CONTAINER_ENV: "FOO,BAR" }, {})).toEqual(["FOO", "BAR"]);
  });

  it("lets the env var win over the config file", () => {
    expect(resolveForwardedEnv({ PI_CONTAINER_ENV: "BAZ" }, { env: ["FOO"] })).toEqual(["BAZ"]);
  });

  it("drops blank and whitespace-only entries", () => {
    expect(resolveForwardedEnv({}, { env: ["FOO", "", "  ", "BAR"] })).toEqual(["FOO", "BAR"]);
    expect(resolveForwardedEnv({ PI_CONTAINER_ENV: "FOO,,  ,BAR" }, {})).toEqual(["FOO", "BAR"]);
  });
});

describe("forwardedEnvValues", () => {
  it("returns an empty record for undefined env", () => {
    expect(forwardedEnvValues(undefined, ["FOO"])).toEqual({});
  });

  it("forwards PI_* and AI_AGENT by default", () => {
    expect(
      forwardedEnvValues({ PI_CODING_AGENT: "true", AI_AGENT: "pi", SECRET: "s" }, []),
    ).toEqual({
      PI_CODING_AGENT: "true",
      AI_AGENT: "pi",
    });
  });

  it("forwards listed names and skips unlisted ones", () => {
    expect(forwardedEnvValues({ FOO: "1", BAR: "2", PI_X: "3" }, ["FOO"])).toEqual({
      FOO: "1",
      PI_X: "3",
    });
  });

  it("ignores non-string values", () => {
    expect(forwardedEnvValues({ FOO: "1", COUNT: 3 as unknown as string }, ["FOO"])).toEqual({
      FOO: "1",
    });
  });

  it("does not forward PATH, HOME, or TMPDIR unless listed", () => {
    expect(forwardedEnvValues({ PATH: "/usr/bin", HOME: "/root", TMPDIR: "/tmp" }, [])).toEqual({});
  });
});

describe("resolveSmolfile", () => {
  it("is undefined when neither env nor config name a Smolfile", () => {
    expect(resolveSmolfile({}, {}, "/ws")).toBeUndefined();
  });

  it("lets PI_CONTAINER_SMOLFILE win over the config key", () => {
    expect(
      resolveSmolfile({ PI_CONTAINER_SMOLFILE: "a.toml" }, { smolfile: "b.toml" }, "/ws"),
    ).toBe("/ws/a.toml");
  });

  it("falls back to the config key", () => {
    expect(resolveSmolfile({}, { smolfile: "machines/dev.toml" }, "/ws")).toBe(
      "/ws/machines/dev.toml",
    );
  });

  it("keeps absolute paths as given and drops blank values", () => {
    expect(resolveSmolfile({ PI_CONTAINER_SMOLFILE: "/etc/Smolfile" }, {}, "/ws")).toBe(
      "/etc/Smolfile",
    );
    expect(
      resolveSmolfile({ PI_CONTAINER_SMOLFILE: "  " }, { smolfile: " " }, "/ws"),
    ).toBeUndefined();
  });
});

describe("tmpDirMount", () => {
  it("mounts the host temp dir read-only at the same guest path", () => {
    expect(tmpDirMount("/var/folders/11/abc/T")).toBe(
      "/var/folders/11/abc/T:/var/folders/11/abc/T:ro",
    );
  });

  it("skips /tmp, whose read-only mount would shadow the container's writable temp dir", () => {
    expect(tmpDirMount("/tmp")).toBeUndefined();
  });
});
