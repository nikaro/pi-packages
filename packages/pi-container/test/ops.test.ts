import { describe, expect, it } from "vitest";
import {
  createContainerBashOps,
  createContainerEditOps,
  createContainerFindOps,
  createContainerReadOps,
  runContainerGrep,
} from "../src/ops.ts";
import type { ContainerSandbox } from "../src/runtime.ts";

const PROJECT = "/home/user/project";

type ExecResult = { exitCode: number | null; stdout: string; stderr: string };
type ExecCall = { argv: string[]; opts?: Record<string, unknown> };

/**
 * Fake sandbox dispatching on the in-machine command name (fd/rg/test) with
 * canned exec results; records every call for argument assertions.
 */
function fakeSandbox(commands: {
  fd?: (argv: string[]) => ExecResult;
  rg?: (argv: string[]) => ExecResult;
  sh?: (argv: string[]) => ExecResult;
  test?: (argv: string[]) => ExecResult;
}): { sandbox: ContainerSandbox; calls: ExecCall[] } {
  const calls: ExecCall[] = [];
  const sandbox = {
    localCwd: PROJECT,
    execWithRestart: async (argv: string[], opts?: Record<string, unknown>) => {
      calls.push({ argv, opts });
      const command = argv[0];
      return (
        commands[command as "fd" | "rg" | "sh" | "test"]?.(argv) ?? {
          exitCode: 1,
          stdout: "",
          stderr: "",
        }
      );
    },
    ensure: async () => {},
  } as unknown as ContainerSandbox;
  return { sandbox, calls };
}

/** rg JSON event line (match or context). */
function rgEvent(type: "match" | "context", file: string, line: number, text: string): string {
  return JSON.stringify({
    type,
    data: { path: { text: file }, line_number: line, lines: { text } },
  });
}

describe("container read/edit access ops", () => {
  const sh = (stdout: string): ExecResult => ({ exitCode: 0, stdout, stderr: "" });

  it("rejects a path that names nothing with code ENOENT so pi retries spellings", async () => {
    const { sandbox } = fakeSandbox({ sh: () => sh("ENOENT") });
    await expect(
      createContainerReadOps(sandbox).access(`${PROJECT}/missing.ts`),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      createContainerEditOps(sandbox).access(`${PROJECT}/missing.ts`),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects an inaccessible path with EACCES, which ends the spelling retry", async () => {
    const { sandbox } = fakeSandbox({ sh: () => sh("EACCES") });
    await expect(createContainerReadOps(sandbox).access(`${PROJECT}/secret`)).rejects.toMatchObject(
      {
        code: "EACCES",
        message: expect.stringContaining("not readable"),
      },
    );
    await expect(
      createContainerEditOps(sandbox).access(`${PROJECT}/readonly`),
    ).rejects.toMatchObject({
      code: "EACCES",
      message: expect.stringContaining("not writable"),
    });
  });

  it("resolves when the path is accessible", async () => {
    const { sandbox } = fakeSandbox({ sh: () => sh("") });
    await expect(createContainerReadOps(sandbox).access(`${PROJECT}/src`)).resolves.toBeUndefined();
    await expect(createContainerEditOps(sandbox).access(`${PROJECT}/src`)).resolves.toBeUndefined();
  });
});

describe("container find op", () => {
  const fdOutput = [
    `${PROJECT}/index.ts`,
    `${PROJECT}/src/index.ts`,
    `${PROJECT}/pkg/src/index.ts`,
    `${PROJECT}/src/deep/util.ts\r`,
    `${PROJECT}/node_modules/lib/index.js`,
  ].join("\n");
  const container: ExecResult = { exitCode: 0, stdout: fdOutput, stderr: "" };
  const find = (response: () => ExecResult) => fakeSandbox({ fd: response });
  const fdCall = (calls: ExecCall[]) => calls.filter((call) => call.argv[0] === "fd").at(-1);

  it("builds pi's fd invocation and filters results by ignore", async () => {
    const { sandbox, calls } = find(() => ({ ...container, exitCode: 0 }));
    const results = await createContainerFindOps(sandbox).glob("*.ts", PROJECT, {
      ignore: ["**/node_modules/**"],
      limit: 11,
    });
    expect(results).toEqual([
      `${PROJECT}/index.ts`,
      `${PROJECT}/src/index.ts`,
      `${PROJECT}/pkg/src/index.ts`,
      `${PROJECT}/src/deep/util.ts`,
    ]);
    expect(fdCall(calls)?.argv).toEqual([
      "fd",
      "--color=never",
      "--hidden",
      "--no-require-git",
      "--glob",
      "--max-results",
      "11",
      "--",
      "*.ts",
      PROJECT,
    ]);
  });

  it("anchors relative path patterns with the glob-escaped search path", async () => {
    const { sandbox, calls } = find(() => container);
    await createContainerFindOps(sandbox).glob("src/*.ts", PROJECT, {
      ignore: [],
      limit: 11,
    });
    expect(fdCall(calls)?.argv).toEqual([
      "fd",
      "--color=never",
      "--hidden",
      "--no-require-git",
      "--glob",
      "--max-results",
      "11",
      "--full-path",
      "--ignore-case",
      "--",
      `${PROJECT}/src/*.ts`,
      PROJECT,
    ]);
  });

  it("skips --no-require-git inside a repo and keeps absolute patterns as given", async () => {
    const { sandbox, calls } = fakeSandbox({
      // The ".git" probe succeeds at the search root, matching pi's
      // host-side walk inside a repo.
      test: (argv) =>
        argv.at(-1) === `${PROJECT}/.git`
          ? { exitCode: 0, stdout: "", stderr: "" }
          : { exitCode: 1, stdout: "", stderr: "" },
      fd: () => container,
    });
    await createContainerFindOps(sandbox).glob(`${PROJECT}/src/*.ts`, PROJECT, {
      ignore: [],
      limit: 11,
    });
    expect(fdCall(calls)?.argv).toEqual([
      "fd",
      "--color=never",
      "--hidden",
      "--glob",
      "--max-results",
      "11",
      "--full-path",
      "--",
      `${PROJECT}/src/*.ts`,
      PROJECT,
    ]);
  });

  it("throws fd's stderr on failure", async () => {
    const { sandbox } = find(() => ({ exitCode: 127, stdout: "", stderr: "exec: fd: not found" }));
    await expect(
      createContainerFindOps(sandbox).glob("*.ts", PROJECT, { ignore: [], limit: 2 }),
    ).rejects.toThrow("exec: fd: not found");
  });
});

describe("container bash op", () => {
  it("forwards only PI_*, AI_AGENT and the listed env names", async () => {
    const calls: ExecCall[] = [];
    const sandbox = {
      localCwd: PROJECT,
      shellPath: "/bin/bash",
      execWithRestart: async (argv: string[], opts?: Record<string, unknown>) => {
        calls.push({ argv, opts });
        return { exitCode: 0, stdout: "", stderr: "" };
      },
      ensure: async () => {},
    } as unknown as ContainerSandbox;

    const ops = createContainerBashOps(sandbox, PROJECT, ["FOO"]);
    await ops.exec("echo hi", PROJECT, {
      env: { FOO: "1", BAR: "2", PI_X: "3", HOME: "/Users/x", PATH: "/usr/bin" },
      onData: () => {},
    });

    const call = calls[0];
    expect(call.argv).toEqual(["/bin/bash", "-lc", "echo hi"]);
    expect(call.opts).toMatchObject({
      cwd: PROJECT,
      env: { FOO: "1", PI_X: "3" },
    });
    expect(call.opts?.env).not.toHaveProperty("BAR");
    expect(call.opts?.env).not.toHaveProperty("HOME");
    expect(call.opts?.env).not.toHaveProperty("PATH");
  });
});

describe("container grep op", () => {
  it("runs rg inside the search dir and replays matches with context", async () => {
    const stdout = [
      rgEvent("context", "./src/index.ts", 2, "before\n"),
      rgEvent("match", "./src/index.ts", 3, "const x = 1;\n"),
      rgEvent("context", "./src/index.ts", 4, "after\n"),
    ].join("\n");
    const { sandbox, calls } = fakeSandbox({
      rg: () => ({ exitCode: 0, stdout, stderr: "" }),
      test: () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });
    const result = await runContainerGrep(sandbox, {
      path: PROJECT,
      pattern: "x",
      glob: "./src/*.ts",
      context: 1,
    });
    expect(result.content[0]?.text).toBe(
      "src/index.ts-2- before\nsrc/index.ts:3: const x = 1;\nsrc/index.ts-4- after",
    );
    expect(result.details).toBeUndefined();
    const rgCall = calls.filter((call) => call.argv[0] === "rg").at(-1);
    expect(rgCall?.argv).toEqual([
      "rg",
      "--no-config",
      "--json",
      "--line-number",
      "--color=never",
      "--hidden",
      "--glob",
      "src/*.ts",
      "--context",
      "1",
      "--",
      "x",
      ".",
    ]);
    expect(rgCall?.opts).toEqual({ cwd: PROJECT });
  });

  it("searches a file by its path and shows its basename", async () => {
    const { sandbox } = fakeSandbox({
      rg: () => ({
        exitCode: 0,
        stdout: rgEvent("match", `${PROJECT}/src/index.ts`, 3, "const x = 1;\n"),
        stderr: "",
      }),
      test: (argv) => ({
        exitCode: argv.includes("-d") ? 1 : 0,
        stdout: "",
        stderr: "",
      }),
    });
    const result = await runContainerGrep(sandbox, {
      path: `${PROJECT}/src/index.ts`,
      pattern: "x",
    });
    expect(result.content[0]?.text).toBe("index.ts:3: const x = 1;");
  });

  it("stops at the match limit and reports when more matches exist", async () => {
    const stdout = [
      rgEvent("match", "./a.ts", 1, "one\n"),
      rgEvent("context", "./a.ts", 2, "two\n"),
      rgEvent("match", "./a.ts", 9, "nine\n"),
    ].join("\n");
    const { sandbox } = fakeSandbox({
      rg: () => ({ exitCode: 0, stdout, stderr: "" }),
      test: () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });
    const result = await runContainerGrep(sandbox, {
      path: PROJECT,
      pattern: "e",
      context: 1,
      limit: 1,
    });
    expect(result.content[0]?.text).toBe(
      "a.ts:1: one\na.ts-2- two\n\n[1 matches limit reached. Use limit=2 for more, or refine pattern]",
    );
    expect(result.details).toEqual({ matchLimitReached: 1 });
  });

  it("truncates long lines and reports it", async () => {
    const long = "a".repeat(600);
    const { sandbox } = fakeSandbox({
      rg: () => ({ exitCode: 0, stdout: rgEvent("match", "./a.ts", 1, `${long}\n`), stderr: "" }),
      test: () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });
    const result = await runContainerGrep(sandbox, { path: PROJECT, pattern: "a" });
    expect(result.content[0]?.text).toBe(
      `a.ts:1: ${"a".repeat(500)}... [truncated]\n\n[Some lines truncated to 500 chars. Use read tool to see full lines]`,
    );
    expect(result.details).toEqual({ linesTruncated: true });
  });

  it("returns no matches on rg exit 1 and throws stderr on real failures", async () => {
    const none = fakeSandbox({
      rg: () => ({ exitCode: 1, stdout: "", stderr: "" }),
      test: () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });
    const noMatch = await runContainerGrep(none.sandbox, { path: PROJECT, pattern: "x" });
    expect(noMatch.content[0]?.text).toBe("No matches found");

    const failing = fakeSandbox({
      rg: () => ({ exitCode: 2, stdout: "", stderr: "regex parse error" }),
      test: () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });
    await expect(
      runContainerGrep(failing.sandbox, { path: PROJECT, pattern: "x" }),
    ).rejects.toThrow("regex parse error");
  });
});
