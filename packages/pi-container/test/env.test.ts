import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  containerEnvArgs,
  resolveNodeModulesShadow,
  sanitizeContainerEnv,
  tmpDirMount,
} from "../src/env.ts";

describe("sanitizeContainerEnv", () => {
  it("drops non-string values and passes strings through", () => {
    expect(sanitizeContainerEnv(undefined)).toBeUndefined();
    expect(sanitizeContainerEnv({ API_KEY: "k", COUNT: 3 as unknown as string })).toEqual({
      API_KEY: "k",
    });
  });

  it("pins TMPDIR and HOME and drops host shell state and XDG_* overrides", () => {
    expect(
      sanitizeContainerEnv(
        {
          HOME: "/Users/nicolas",
          PATH: "/opt/homebrew/bin:/usr/bin",
          PWD: "/Users/nicolas/project",
          OLDPWD: "/Users/nicolas",
          SHELL: "/bin/zsh",
          SHLVL: "2",
          TMPDIR: "/var/folders/11/abc/T/",
          XDG_CACHE_HOME: "/Users/nicolas/.cache",
          XDG_DATA_HOME: "/Users/nicolas/.local/share",
          EDITOR: "vim",
        },
        "/root",
      ),
    ).toEqual({ HOME: "/root", TMPDIR: "/tmp", EDITOR: "vim" });
  });

  it("defaults the guest home to /root", () => {
    expect(sanitizeContainerEnv({ HOME: "/Users/nicolas" })).toEqual({ HOME: "/root" });
  });
});

describe("containerEnvArgs", () => {
  it("returns no -e flags for an undefined env", () => {
    expect(containerEnvArgs(undefined)).toEqual([]);
  });

  it("serializes sanitized entries as -e key=value pairs", () => {
    expect(containerEnvArgs({ EDITOR: "vim", PATH: "/usr/bin" })).toEqual(["-e", "EDITOR=vim"]);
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
