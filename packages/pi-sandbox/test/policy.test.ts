import { mkdtempSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  allowsAllDomains,
  canonicalizePath,
  decideWritePolicy,
  matchesPattern,
} from "../src/policy.ts";

describe("policy", () => {
  it("reports all-domains allowed only for the wildcard pattern", () => {
    expect(allowsAllDomains(["*"])).toBe(true);
    expect(allowsAllDomains(undefined)).toBe(false);
    expect(allowsAllDomains([])).toBe(false);
    expect(allowsAllDomains(["github.com"])).toBe(false);
  });

  it("denies, allows, and blocks write paths by policy lists", () => {
    expect(decideWritePolicy("/tmp/file", ["/tmp"], ["/tmp/file"])).toBe("deny");
    expect(decideWritePolicy("/tmp/file", ["/tmp"], [])).toBe("allow");
    expect(decideWritePolicy("/tmp/file", ["/var"], [])).toBe("block");
    expect(decideWritePolicy("/tmp/file", [], [])).toBe("block");
  });

  it("supports directory prefixes and globs on paths", () => {
    const root = canonicalizePath(mkdtempSync(join(tmpdir(), "pi-sandbox-policy-")));
    expect(matchesPattern(join(root, "nested", "file.txt"), [root])).toBe(true);
    expect(matchesPattern(join(root, "file.pem"), [join(root, "*.pem")])).toBe(true);
    expect(matchesPattern(join(root, "file.txt"), [join(root, "*.pem")])).toBe(false);
  });

  it("treats literal entries as concrete paths, never globs", () => {
    const root = canonicalizePath(mkdtempSync(join(tmpdir(), "pi-sandbox-literal-")));
    const starred = join(root, "a*b", "file.txt");
    // Same pattern string: as a glob it matches any name between a and b.
    expect(matchesPattern(join(root, "aXb"), [join(root, "a*b")])).toBe(true);
    expect(matchesPattern(join(root, "aXb"), [{ path: join(root, "a*b"), literal: true }])).toBe(
      false,
    );
    expect(matchesPattern(starred, [{ path: starred, literal: true }])).toBe(true);
    expect(matchesPattern(join(root, "other"), [{ path: join(root, "a*b"), literal: true }])).toBe(
      false,
    );
  });

  it("supports ? as a single-character glob wildcard", () => {
    expect(matchesPattern("a.txt", ["?.txt"])).toBe(true);
    expect(matchesPattern("ab.txt", ["?.txt"])).toBe(false);
    expect(matchesPattern(".txt", ["?.txt"])).toBe(false);
    expect(matchesPattern("test?.txt", ["test?.txt"])).toBe(true);
    expect(matchesPattern("test1.txt", ["test?.txt"])).toBe(true);
    expect(matchesPattern("test12.txt", ["test?.txt"])).toBe(false);
  });

  it("denies when both allow and deny lists match", () => {
    // Deny rules must always win.
    expect(decideWritePolicy("/tmp/file", ["/tmp"], ["/tmp/file"])).toBe("deny");
  });

  it("canonicalizes a normal existing path", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sandbox-real-"));
    expect(canonicalizePath(root)).toBe(realpathSync.native(root));
  });

  it("canonicalizes a nonexistent path with a real parent", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sandbox-parent-"));
    const child = join(root, "does", "not", "exist");
    expect(canonicalizePath(child)).toBe(join(realpathSync.native(root), "does", "not", "exist"));
  });

  it("falls back to absolutePath when nothing in the chain resolves", () => {
    // Use a path under a nonexistent temp dir so no ancestor exists.
    const fake = join(tmpdir(), "pi-sandbox-fake-" + Date.now(), "a", "b");
    expect(canonicalizePath(fake)).toBe(resolve(fake));
  });

  it("matches exact paths without wildcards", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sandbox-exact-"));
    const file = join(root, "file.txt");
    expect(matchesPattern(file, [file])).toBe(true);
    expect(matchesPattern(file, [join(root, "other.txt")])).toBe(false);
  });

  it("matches trailing-slash patterns as directory prefixes", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sandbox-trailing-"));
    expect(matchesPattern(join(root, "nested", "file"), [root + "/"])).toBe(true);
  });

  it("expands tilde to home directory in paths and patterns", () => {
    const home = realpathSync.native(homedir());
    expect(matchesPattern(join(home, ".config"), ["~/.config"])).toBe(true);
    expect(matchesPattern(join(home, "a.txt"), ["~/*.txt"])).toBe(true);
  });

  it("supports double-star globs for deep nesting", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sandbox-deep-"));
    expect(matchesPattern(join(root, "a", "b", "c.pem"), [join(root, "**/*.pem")])).toBe(true);
    expect(matchesPattern(join(root, "a", "b", "c.txt"), [join(root, "**/*.pem")])).toBe(false);
  });

  it("returns false when no pattern matches", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sandbox-nomatch-"));
    expect(matchesPattern(join(root, "file.txt"), [join(root, "*.pem")])).toBe(false);
  });

  it("canonicalizes symlinks and nonexistent descendants", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sandbox-canonical-"));
    const real = join(root, "real");
    const link = join(root, "link");
    mkdirSync(real);
    symlinkSync(real, link);
    expect(canonicalizePath(join(link, "new", "file"))).toBe(
      join(canonicalizePath(real), "new", "file"),
    );
  });
});
