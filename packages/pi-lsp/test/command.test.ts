import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  commandExists,
  commandPathValue,
  mergeEnvironment,
  resolveCommandPath,
} from "../command.ts";

let tmp: string;
let binDir: string;

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "pi-lsp-command-"));
  binDir = path.join(tmp, "bin");
  mkdirSync(binDir);
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function executable(name: string, directory = binDir) {
  const filePath = path.join(directory, name);
  writeFileSync(filePath, "#!/bin/sh\n");
  chmodSync(filePath, 0o755);
  return filePath;
}

describe("resolveCommandPath", () => {
  it("finds executables on PATH and skips non-executable files", () => {
    executable("tool");
    writeFileSync(path.join(binDir, "plain"), "data");
    expect(resolveCommandPath("tool", tmp, binDir)).toBe(path.join(binDir, "tool"));
    expect(resolveCommandPath("plain", tmp, binDir)).toBeUndefined();
    expect(resolveCommandPath("missing", tmp, binDir)).toBeUndefined();
  });

  it("resolves absolute and cwd-relative paths directly", () => {
    const filePath = executable("tool");
    expect(resolveCommandPath(filePath)).toBe(filePath);
    expect(resolveCommandPath("./bin/tool", tmp)).toBe(path.join(tmp, "bin", "tool"));
  });

  it("prefers the first PATH directory holding the command", () => {
    executable("tool");
    const otherDir = path.join(tmp, "other");
    mkdirSync(otherDir);
    executable("tool", otherDir);
    expect(resolveCommandPath("tool", tmp, `${binDir}:${otherDir}`)).toBe(
      path.join(binDir, "tool"),
    );
  });
});

describe("commandExists", () => {
  it("reflects resolution success", () => {
    executable("tool");
    expect(commandExists("tool", tmp, binDir)).toBe(true);
    expect(commandExists("missing", tmp, binDir)).toBe(false);
  });
});

describe("commandPathValue", () => {
  it("prefers the server env PATH over the process PATH", () => {
    expect(commandPathValue({ PATH: "/server/bin" })).toBe("/server/bin");
    expect(commandPathValue()).toBe(process.env.PATH ?? "");
  });
});

describe("mergeEnvironment", () => {
  it("layers overrides on top of the process environment", () => {
    const merged = mergeEnvironment({ PI_LSP_TEST: "1" });
    expect(merged.PI_LSP_TEST).toBe("1");
    expect(merged.PATH).toBe(process.env.PATH);
  });

  it("returns the process environment without overrides", () => {
    expect(mergeEnvironment(undefined)).toEqual(process.env);
  });
});
