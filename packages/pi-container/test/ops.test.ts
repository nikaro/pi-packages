import { describe, expect, it } from "vitest";
import { createContainerFindOps, runContainerGrep } from "../src/ops.ts";
import type { ContainerSandbox } from "../src/runtime.ts";

/**
 * Fake sandbox dispatching on the in-container command name (fd/rg/test) with
 * canned exec results; records every call for argument assertions.
 */
function fakeSandbox(commands: {
  fd?: (args: string[]) => ExecResult;
  rg?: (args: string[]) => ExecResult;
  test?: (args: string[]) => ExecResult;
}): { sandbox: ContainerSandbox; calls: string[][] } {
  const calls: string[][] = [];
  const sandbox = {
    name: "pi-container-test",
    runtime: "docker",
    execWithRestart: async (args: string[]) => {
      calls.push(args);
      const command = args[args.indexOf("pi-container-test") + 1];
      return (
        commands[command as "fd" | "rg" | "test"]?.(args) ?? {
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

type ExecResult = { exitCode: number | null; stdout: string; stderr: string };

/** rg JSON event line (match or context). */
function rgEvent(type: "match" | "context", file: string, line: number, text: string): string {
  return JSON.stringify({
    type,
    data: { path: { text: file }, line_number: line, lines: { text } },
  });
}

describe("container find op", () => {
  const fdOutput = [
    "/workspace/index.ts",
    "/workspace/src/index.ts",
    "/workspace/pkg/src/index.ts",
    "/workspace/src/deep/util.ts\r",
    "/workspace/node_modules/lib/index.js",
  ].join("\n");
  const container: ExecResult = { exitCode: 0, stdout: fdOutput, stderr: "" };
  const find = (response: () => ExecResult) => fakeSandbox({ fd: response });
  const fdCall = (calls: string[][]) => calls.filter((call) => call.includes("fd")).at(-1);

  it("builds pi's fd invocation and filters results by ignore", async () => {
    const { sandbox, calls } = find(() => ({ ...container, exitCode: 0 }));
    const results = await createContainerFindOps(sandbox).glob("*.ts", "/workspace", {
      ignore: ["**/node_modules/**"],
      limit: 11,
    });
    expect(results).toEqual([
      "/workspace/index.ts",
      "/workspace/src/index.ts",
      "/workspace/pkg/src/index.ts",
      "/workspace/src/deep/util.ts",
    ]);
    expect(fdCall(calls)).toEqual([
      "exec",
      "pi-container-test",
      "fd",
      "--color=never",
      "--hidden",
      "--no-require-git",
      "--glob",
      "--max-results",
      "11",
      "--",
      "*.ts",
      "/workspace",
    ]);
  });

  it("anchors relative path patterns with the glob-escaped search path", async () => {
    const { sandbox, calls } = find(() => container);
    await createContainerFindOps(sandbox).glob("src/*.ts", "/workspace", {
      ignore: [],
      limit: 11,
    });
    expect(fdCall(calls)).toEqual([
      "exec",
      "pi-container-test",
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
      "/workspace/src/*.ts",
      "/workspace",
    ]);
  });

  it("skips --no-require-git inside a repo and keeps absolute patterns as given", async () => {
    const { sandbox, calls } = fakeSandbox({
      // The ".git" probe succeeds at the search root, matching pi's
      // host-side walk inside a repo.
      test: (args) =>
        args.at(-1) === "/workspace/.git"
          ? { exitCode: 0, stdout: "", stderr: "" }
          : { exitCode: 1, stdout: "", stderr: "" },
      fd: () => container,
    });
    await createContainerFindOps(sandbox).glob("/workspace/src/*.ts", "/workspace", {
      ignore: [],
      limit: 11,
    });
    expect(fdCall(calls)).toEqual([
      "exec",
      "pi-container-test",
      "fd",
      "--color=never",
      "--hidden",
      "--glob",
      "--max-results",
      "11",
      "--full-path",
      "--",
      "/workspace/src/*.ts",
      "/workspace",
    ]);
  });

  it("throws fd's stderr on failure", async () => {
    const { sandbox } = find(() => ({ exitCode: 127, stdout: "", stderr: "exec: fd: not found" }));
    await expect(
      createContainerFindOps(sandbox).glob("*.ts", "/workspace", { ignore: [], limit: 2 }),
    ).rejects.toThrow("exec: fd: not found");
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
      path: "/workspace",
      pattern: "x",
      glob: "./src/*.ts",
      context: 1,
    });
    expect(result.content[0]?.text).toBe(
      "src/index.ts-2- before\nsrc/index.ts:3: const x = 1;\nsrc/index.ts-4- after",
    );
    expect(result.details).toBeUndefined();
    expect(calls.filter((call) => call.includes("rg")).at(-1)).toEqual([
      "exec",
      "-w",
      "/workspace",
      "pi-container-test",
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
  });

  it("searches a file by its path and shows its basename", async () => {
    const { sandbox } = fakeSandbox({
      rg: () => ({
        exitCode: 0,
        stdout: rgEvent("match", "/workspace/src/index.ts", 3, "const x = 1;\n"),
        stderr: "",
      }),
      test: (args) => ({
        exitCode: args.includes("-d") ? 1 : 0,
        stdout: "",
        stderr: "",
      }),
    });
    const result = await runContainerGrep(sandbox, {
      path: "/workspace/src/index.ts",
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
      path: "/workspace",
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
    const result = await runContainerGrep(sandbox, { path: "/workspace", pattern: "a" });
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
    const noMatch = await runContainerGrep(none.sandbox, { path: "/workspace", pattern: "x" });
    expect(noMatch.content[0]?.text).toBe("No matches found");

    const failing = fakeSandbox({
      rg: () => ({ exitCode: 2, stdout: "", stderr: "regex parse error" }),
      test: () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });
    await expect(
      runContainerGrep(failing.sandbox, { path: "/workspace", pattern: "x" }),
    ).rejects.toThrow("regex parse error");
  });
});
