import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  containerEnvArgs,
  resolveForwardedEnv,
  resolveNodeModulesShadow,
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

describe("containerEnvArgs", () => {
  it("returns no -e flags for undefined env", () => {
    expect(containerEnvArgs(undefined, ["FOO"])).toEqual([]);
  });

  it("forwards PI_* and AI_AGENT by default", () => {
    expect(containerEnvArgs({ PI_CODING_AGENT: "true", AI_AGENT: "pi", SECRET: "s" }, [])).toEqual([
      "-e",
      "PI_CODING_AGENT=true",
      "-e",
      "AI_AGENT=pi",
    ]);
  });

  it("forwards listed names and skips unlisted ones", () => {
    expect(containerEnvArgs({ FOO: "1", BAR: "2", PI_X: "3" }, ["FOO"])).toEqual([
      "-e",
      "FOO=1",
      "-e",
      "PI_X=3",
    ]);
  });

  it("ignores non-string values", () => {
    expect(containerEnvArgs({ FOO: "1", COUNT: 3 as unknown as string }, ["FOO"])).toEqual([
      "-e",
      "FOO=1",
    ]);
  });

  it("does not forward PATH, HOME, or TMPDIR unless listed", () => {
    expect(containerEnvArgs({ PATH: "/usr/bin", HOME: "/root", TMPDIR: "/tmp" }, [])).toEqual([]);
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

describe("resolveNodeModulesShadow", () => {
  it("defaults to auto: shadowed for JS projects, shared otherwise", () => {
    expect(resolveNodeModulesShadow({}, {}, "/nonexistent")).toBe(false);
    const jsRoot = mkdtempSync(path.join(tmpdir(), "pi-container-js-"));
    try {
      writeFileSync(path.join(jsRoot, "package.json"), "{}");
      expect(resolveNodeModulesShadow({}, {}, jsRoot)).toBe(true);
      rmSync(path.join(jsRoot, "package.json"));
      mkdirSync(path.join(jsRoot, "node_modules"));
      expect(resolveNodeModulesShadow({}, {}, jsRoot)).toBe(true);
    } finally {
      rmSync(jsRoot, { recursive: true, force: true });
    }
  });

  it("treats true, 1, and on as enabled", () => {
    for (const value of ["true", "1", "on", "ON", " True "]) {
      expect(
        resolveNodeModulesShadow({ PI_CONTAINER_NODE_MODULES: value }, {}, "/nonexistent"),
      ).toBe(true);
    }
    expect(resolveNodeModulesShadow({}, { nodeModules: true }, "/nonexistent")).toBe(true);
    expect(resolveNodeModulesShadow({}, { nodeModules: "on" }, "/nonexistent")).toBe(true);
  });

  it("treats false, 0, and off as disabled", () => {
    for (const value of ["false", "0", "off", "OFF", " False "]) {
      expect(
        resolveNodeModulesShadow({ PI_CONTAINER_NODE_MODULES: value }, {}, "/nonexistent"),
      ).toBe(false);
    }
    for (const value of ["false", "0", "off", "False"]) {
      expect(resolveNodeModulesShadow({}, { nodeModules: value }, "/nonexistent")).toBe(false);
    }
    expect(resolveNodeModulesShadow({}, { nodeModules: false }, "/nonexistent")).toBe(false);
  });

  it("treats any other env value as enabled", () => {
    expect(
      resolveNodeModulesShadow({ PI_CONTAINER_NODE_MODULES: "true" }, {}, "/nonexistent"),
    ).toBe(true);
    expect(resolveNodeModulesShadow({ PI_CONTAINER_NODE_MODULES: "1" }, {}, "/nonexistent")).toBe(
      true,
    );
  });

  it("lets the env var win over the config file and JS detection", () => {
    const env = { PI_CONTAINER_NODE_MODULES: "off" };
    expect(resolveNodeModulesShadow(env, { nodeModules: true }, "/nonexistent")).toBe(false);
    expect(resolveNodeModulesShadow(env, {}, "/nonexistent")).toBe(false);
  });

  it("falls through an empty env value to the config file", () => {
    expect(resolveNodeModulesShadow({ PI_CONTAINER_NODE_MODULES: "  " }, {}, "/nonexistent")).toBe(
      false,
    );
    expect(
      resolveNodeModulesShadow(
        { PI_CONTAINER_NODE_MODULES: "  " },
        { nodeModules: true },
        "/nonexistent",
      ),
    ).toBe(true);
  });
});
