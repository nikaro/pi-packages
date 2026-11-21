import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createContainerFindOps, runContainerGrep } from "../src/ops.ts";
import type { ContainerSandbox } from "../src/runtime.ts";

/**
 * End-to-end check against the real fd and rg, run through the ops' exact
 * code paths. Skipped where the binaries are absent (they ship in the
 * container image, not on every dev host); the exec vector is translated to
 * local spawns, so the sandbox here plays the container runtime.
 */
const hasTools =
  spawnSync("fd", ["--version"]).status === 0 && spawnSync("rg", ["--version"]).status === 0;

describe.skipIf(!hasTools)("container tools against real fd/rg", () => {
  let root: string;
  const ignore = ["**/node_modules/**", "**/.git/**"];

  /** Sandbox whose exec calls run fd/rg/test locally with the same arguments. */
  const localSandbox = (): ContainerSandbox => {
    const translate = (args: string[]) => {
      const idx = args.indexOf("pi-container-test");
      const binary = args[idx + 1];
      const rest = args.slice(idx + 2);
      const cwd = args[1] === "-w" ? args[2] : undefined;
      const run = spawnSync(binary, rest, {
        cwd,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      return { exitCode: run.status, stdout: run.stdout ?? "", stderr: run.stderr ?? "" };
    };
    return {
      name: "pi-container-test",
      execWithRestart: async (args: string[]) => translate(args),
      ensure: async () => {},
    } as unknown as ContainerSandbox;
  };

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), "pi-container-tools-"));
    mkdirSync(path.join(root, "src/deep"), { recursive: true });
    mkdirSync(path.join(root, "pkg/src"), { recursive: true });
    mkdirSync(path.join(root, "node_modules/lib"), { recursive: true });
    mkdirSync(path.join(root, ".git"), { recursive: true });
    writeFileSync(path.join(root, "index.ts"), "top level ts\n");
    writeFileSync(path.join(root, ".hidden.ts"), "hidden ts\n");
    writeFileSync(path.join(root, "README.md"), "hello world readme\n");
    writeFileSync(path.join(root, "src/a.ts"), "hello\nfoo\n");
    writeFileSync(path.join(root, "src/b.TS"), "MIXED CASE\n");
    writeFileSync(path.join(root, "src/deep/util.ts"), "util\n");
    writeFileSync(path.join(root, "pkg/src/a.ts"), "nested\n");
    writeFileSync(path.join(root, "node_modules/lib/index.js"), "junk\n");
    writeFileSync(path.join(root, ".git/config"), "core\n");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("find: matches name patterns at any depth, with smart case and dotfiles, minus ignore", async () => {
    const results = await createContainerFindOps(localSandbox()).glob("*.ts", root, {
      ignore,
      limit: 1001,
    });
    expect(results.map((p) => path.relative(root, p)).sort()).toEqual(
      [".hidden.ts", "index.ts", "pkg/src/a.ts", "src/a.ts", "src/b.TS", "src/deep/util.ts"].sort(),
    );
  });

  it("find: anchors path patterns to the search directory", async () => {
    const ops = createContainerFindOps(localSandbox());
    const anchored = await ops.glob("src/*.ts", root, { ignore, limit: 1001 });
    expect(anchored.map((p) => path.relative(root, p)).sort()).toEqual(["src/a.ts", "src/b.TS"]);
    const anyDepth = await ops.glob("**/src/*.ts", root, { ignore, limit: 1001 });
    expect(anyDepth.map((p) => path.relative(root, p)).sort()).toEqual([
      "pkg/src/a.ts",
      "src/a.ts",
      "src/b.TS",
    ]);
    const stripped = await ops.glob("./src/*.ts", root, { ignore, limit: 1001 });
    expect(stripped.map((p) => path.relative(root, p)).sort()).toEqual(["src/a.ts", "src/b.TS"]);
  });

  it("find: caps results at the limit pi passes", async () => {
    const results = await createContainerFindOps(localSandbox()).glob("*.ts", root, {
      ignore,
      limit: 3,
    });
    expect(results).toHaveLength(3);
  });

  it("find: reports rg has no matches without erroring when nothing matches", async () => {
    const results = await createContainerFindOps(localSandbox()).glob("*.nomatch", root, {
      ignore,
      limit: 11,
    });
    expect(results).toEqual([]);
  });

  it("grep: replays matches with context in pi's output contract", async () => {
    const result = await runContainerGrep(localSandbox(), {
      path: root,
      pattern: "foo",
      context: 1,
    });
    expect(result.content[0]?.text).toBe("src/a.ts-1- hello\nsrc/a.ts:2: foo");
    expect(result.details).toBeUndefined();
  });

  it("grep: anchors the glob filter and applies ignoreCase", async () => {
    const ops = localSandbox();
    const filtered = await runContainerGrep(ops, {
      path: root,
      pattern: "nested",
      glob: "src/*.ts",
    });
    expect(filtered.content[0]?.text).toBe("No matches found");

    const caseSensitive = await runContainerGrep(ops, { path: root, pattern: "mixed", glob: "." });
    expect(caseSensitive.content[0]?.text).toBe("No matches found");

    const caseInsensitive = await runContainerGrep(ops, {
      path: root,
      pattern: "mixed",
      ignoreCase: true,
    });
    expect(caseInsensitive.content[0]?.text).toBe("src/b.TS:1: MIXED CASE");
  });

  it("grep: stops at the match limit with a notice, and reports rg failures", async () => {
    const limited = await runContainerGrep(localSandbox(), {
      path: root,
      pattern: "o", // "hello", "core", "top level ts", "hello world readme"
      limit: 1,
    });
    expect(limited.details).toEqual({ matchLimitReached: 1 });
    expect(limited.content[0]?.text).toContain("1 matches limit reached. Use limit=2 for more");

    await expect(runContainerGrep(localSandbox(), { path: root, pattern: "(" })).rejects.toThrow(
      /regex parse error/,
    );
  });
});
