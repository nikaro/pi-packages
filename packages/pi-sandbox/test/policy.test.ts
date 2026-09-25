import { mkdtempSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  allowsAllDomains,
  canonicalizePath,
  decideWritePolicy,
  domainIsAllowed,
  extractDomainsFromCommand,
  matchesPattern,
} from "../src/policy.ts";

describe("policy", () => {
  it("extracts and deduplicates literal HTTP domains", () => {
    expect(
      extractDomainsFromCommand("curl https://api.example.com/a http://api.example.com/b"),
    ).toEqual(["api.example.com"]);
  });

  it("matches exact, wildcard, and all-domain policies", () => {
    expect(domainIsAllowed("github.com", ["github.com"])).toBe(true);
    expect(domainIsAllowed("api.github.com", ["*.github.com"])).toBe(true);
    expect(domainIsAllowed("notgithub.com", ["*.github.com"])).toBe(false);
    expect(allowsAllDomains(["*"])).toBe(true);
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

  it("supports ? as a single-character glob wildcard", () => {
    expect(matchesPattern("a.txt", ["?.txt"])).toBe(true);
    expect(matchesPattern("ab.txt", ["?.txt"])).toBe(false);
    expect(matchesPattern(".txt", ["?.txt"])).toBe(false);
    expect(matchesPattern("test?.txt", ["test?.txt"])).toBe(true);
    expect(matchesPattern("test1.txt", ["test?.txt"])).toBe(true);
    expect(matchesPattern("test12.txt", ["test?.txt"])).toBe(false);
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
