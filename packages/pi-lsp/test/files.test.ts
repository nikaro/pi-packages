import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "../config.ts";
import {
  collectSupportedFiles,
  directoryUri,
  resolveRoot,
  resolveSupportedFile,
} from "../files.ts";

let root: string;
let outside: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pi-lsp-files-")));
  outside = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pi-lsp-outside-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

function pythonServer(overrides: Partial<Server> = {}): Server {
  return {
    name: "ty",
    command: ["ty", "server"],
    extensions: [".py", ".pyi"],
    skipDirectories: new Set(["node_modules", "skipme"]),
    isDefault: true,
    ...overrides,
  };
}

function touch(relativePath: string, contents = "x = 1\n") {
  const filePath = path.join(root, relativePath);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, contents);
  return filePath;
}

describe("resolveRoot", () => {
  it("resolves relative roots against cwd and rejects missing or file roots", () => {
    expect(resolveRoot(root)).toBe(root);
    expect(() => resolveRoot(root, "missing-dir")).toThrow(/does not exist/);
    touch("file.py");
    expect(() => resolveRoot(root, "file.py")).toThrow(/Expected workspace root to be a directory/);
  });
});

describe("directoryUri", () => {
  it("returns a trailing-slash file URI", () => {
    expect(directoryUri("/tmp/ws")).toBe("file:///tmp/ws/");
  });
});

describe("resolveSupportedFile", () => {
  it("resolves files inside the root and rejects others", () => {
    const server = pythonServer();
    const filePath = touch("pkg/a.py");
    expect(resolveSupportedFile(server, root, "pkg/a.py")).toBe(filePath);
    expect(() => resolveSupportedFile(server, root, "missing.py")).toThrow(/does not exist/);
    expect(() => resolveSupportedFile(server, root, "pkg")).toThrow(/Expected a file/);
  });

  it("rejects unsupported extensions and escapes outside the root", () => {
    const server = pythonServer();
    touch("a.js");
    touch("b.py");
    expect(() => resolveSupportedFile(server, root, "a.js")).toThrow(/supported file/);
    expect(() => resolveSupportedFile(server, root, "../outside.py")).toThrow(
      /escapes workspace root/,
    );
  });

  it("rejects paths whose symlink target leaves the root", () => {
    touch("link.py");
    symlinkSync(path.join(outside, "no-such-file"), path.join(root, "evil.py"));
    expect(() => resolveSupportedFile(pythonServer(), root, "evil.py")).toThrow(/does not exist/);
    symlinkSync(outside, path.join(root, "dir-link"));
    writeFileSync(path.join(outside, "outside-check.py"), "x = 1\n");
    expect(() =>
      resolveSupportedFile(pythonServer(), root, path.join("dir-link", "outside-check.py")),
    ).toThrow(/outside workspace root/);
  });
});

describe("collectSupportedFiles", () => {
  it("walks the root, skips configured directories and deduplicates", () => {
    const a = touch("a.py");
    const nested = touch("pkg/b.py");
    touch("pkg/node_modules/c.py");
    touch("skipme/d.py");
    touch("e.js");
    symlinkSync("pkg", path.join(root, "pkg-alias"));

    const files = collectSupportedFiles(pythonServer(), root, undefined, 10);
    expect(files).toEqual([a, nested]);
  });

  it("collects explicit paths only, in order, and bounds by limit", () => {
    const a = touch("a.py");
    const b = touch("pkg/b.py");
    const c = touch("pkg/c.py");
    const d = touch("d.py");

    expect(collectSupportedFiles(pythonServer(), root, ["pkg", "a.py"], 10)).toEqual([b, c, a]);
    expect(collectSupportedFiles(pythonServer(), root, undefined, 2)).toEqual([a, d]);
  });

  it("rejects requested paths outside the root", () => {
    expect(() => collectSupportedFiles(pythonServer(), root, ["../.."], 10)).toThrow(
      /outside workspace root/,
    );
    expect(() => collectSupportedFiles(pythonServer(), root, ["missing.py"], 10)).toThrow(
      /does not exist/,
    );
  });
});
