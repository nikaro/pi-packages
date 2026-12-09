import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "../config.ts";
import { runDiagnostics, runFix } from "../runner.ts";
import type { StatusContext } from "../types.ts";

const FIXTURE_PATH = path.resolve(new URL("fixtures/lsp-server.mjs", import.meta.url).pathname);

const workspaces: string[] = [];

afterEach(() => {
  for (const workspace of workspaces.splice(0)) {
    rmSync(workspace, { recursive: true, force: true });
  }
});

function makeWorkspace(contents = "x = 1\n") {
  const workspace = mkdtempSync(path.join(os.tmpdir(), "pi-lsp-runner-"));
  workspaces.push(workspace);
  writeFileSync(path.join(workspace, "sample.py"), contents);
  return workspace;
}

function makeEmptyWorkspace() {
  const workspace = mkdtempSync(path.join(os.tmpdir(), "pi-lsp-runner-"));
  workspaces.push(workspace);
  return workspace;
}

function fixtureServer(scenario: string, overrides: Partial<Server> = {}): Server {
  return {
    name: "fixture",
    command: [process.execPath, FIXTURE_PATH, scenario],
    extensions: [".py"],
    skipDirectories: new Set(),
    isDefault: false,
    ...overrides,
  };
}

function statusContext(
  workspace: string,
): StatusContext & { updates: Array<[string, string | undefined]> } {
  const updates: Array<[string, string | undefined]> = [];
  return {
    cwd: workspace,
    updates,
    ui: {
      setStatus: (key, value) => {
        updates.push([key, value]);
      },
    },
  };
}

describe("runDiagnostics", () => {
  it("formats pulled diagnostics with position, severity and source", async () => {
    const workspace = makeWorkspace();
    const ctx = statusContext(workspace);
    const result = await runDiagnostics(fixtureServer("pull"), {}, 3000, undefined, ctx, "lsp");

    expect(result.content[0].text).toBe(
      [
        "fixture LSP diagnostics: 1 diagnostic(s) across 1 file(s).",
        "",
        "sample.py:1:1: error fixture: pull diagnostic",
      ].join("\n"),
    );
    expect(result.details).toMatchObject({
      summary: { files: 1, diagnostics: 1 },
      files: [{ path: "sample.py", diagnostics: [{ message: "pull diagnostic" }] }],
    });
    expect(ctx.updates).toContainEqual(["lsp", "fixture diagnostics"]);
    expect(ctx.updates).toContainEqual(["lsp", undefined]);
  });

  it("reports an empty result for supported files without diagnostics", async () => {
    const workspace = makeWorkspace();
    const result = await runDiagnostics(
      fixtureServer("push-silent", { pushDiagnosticsGraceMs: 100 }),
      {},
      3000,
      undefined,
      statusContext(workspace),
      "lsp",
    );
    expect(result.content[0].text).toBe(
      [
        "fixture LSP diagnostics: 0 diagnostic(s) across 1 file(s).",
        "",
        "sample.py: no diagnostics",
      ].join("\n"),
    );
  });

  it("reports when no supported files exist", async () => {
    const workspace = makeEmptyWorkspace();
    writeFileSync(path.join(workspace, "notes.md"), "text\n");
    const result = await runDiagnostics(
      fixtureServer("pull"),
      {},
      3000,
      undefined,
      statusContext(workspace),
      "lsp",
    );
    expect(result.content[0].text).toBe("fixture LSP found no supported files to check.");
    expect(result.details).toMatchObject({ summary: { files: 0, diagnostics: 0 } });
  });

  it("scopes discovery to requested paths and honors the file limit", async () => {
    const workspace = makeWorkspace();
    mkdirSync(path.join(workspace, "other"));
    writeFileSync(path.join(workspace, "other/a.py"), "y = 2\n");
    writeFileSync(path.join(workspace, "other/b.py"), "z = 3\n");
    writeFileSync(path.join(workspace, "notes.md"), "text\n");

    const limited = await runDiagnostics(
      fixtureServer("pull"),
      { paths: ["other"], limit: 1 },
      3000,
      undefined,
      statusContext(workspace),
      "lsp",
    );
    expect(limited.details.summary).toEqual({ files: 1, diagnostics: 1 });

    const outside = await runDiagnostics(
      fixtureServer("pull"),
      { paths: ["notes.md"] },
      3000,
      undefined,
      statusContext(workspace),
      "lsp",
    );
    expect(outside.content[0].text).toContain("no supported files to check");
  });

  it("rejects when aborted while waiting for diagnostics", { timeout: 20_000 }, async () => {
    const workspace = makeWorkspace();
    const controller = new AbortController();
    const pending = runDiagnostics(
      fixtureServer("push-silent"),
      {},
      5000,
      controller.signal,
      statusContext(workspace),
      "lsp",
    );
    setTimeout(() => controller.abort(), 100);
    await expect(pending).rejects.toThrow(/aborted|cancelled/);
  });
});

describe("runFix", () => {
  it("previews resolved edits without writing", async () => {
    const workspace = makeWorkspace();
    const result = await runFix(
      fixtureServer("code-action", { pushDiagnosticsGraceMs: 100 }),
      { path: "sample.py" },
      3000,
      undefined,
      statusContext(workspace),
      "lsp",
    );

    expect(result.content[0].text).toBe(
      "fixture LSP fix computed changes for sample.py.\n\n// fixed\nx = 1\n",
    );
    expect(result.details).toMatchObject({
      changed: true,
      write: false,
      kind: "source.fixAll",
      appliedActions: [{ title: "fixture fix", kind: "source.fixAll" }],
      text: "// fixed\nx = 1\n",
    });
    expect(readFileSync(path.join(workspace, "sample.py"), "utf8")).toBe("x = 1\n");
  });

  it("writes the fixed text back when requested", async () => {
    const workspace = makeWorkspace();
    const result = await runFix(
      fixtureServer("code-action", { pushDiagnosticsGraceMs: 100 }),
      { path: "sample.py", write: true },
      3000,
      undefined,
      statusContext(workspace),
      "lsp",
    );

    expect(result.content[0].text).toBe("fixture LSP fix updated sample.py.");
    expect(result.details.text).toBeUndefined();
    expect(readFileSync(path.join(workspace, "sample.py"), "utf8")).toBe("// fixed\nx = 1\n");
  });

  it("leaves the file unchanged when no action matches the requested kind", async () => {
    const workspace = makeWorkspace();
    const result = await runFix(
      fixtureServer("code-action", { pushDiagnosticsGraceMs: 100 }),
      { path: "sample.py", kind: "source.organizeImports" },
      3000,
      undefined,
      statusContext(workspace),
      "lsp",
    );

    expect(result.content[0].text).toBe("fixture LSP fix left unchanged sample.py.");
    expect(result.details).toMatchObject({ changed: false, appliedActions: [] });
  });

  it("applies fixes once the server stores the pulled diagnostics", async () => {
    const workspace = makeWorkspace();
    const result = await runFix(
      fixtureServer("pull-confirm"),
      { path: "sample.py", kind: "quickfix" },
      3000,
      undefined,
      statusContext(workspace),
      "lsp",
    );

    expect(result.details).toMatchObject({
      changed: true,
      kind: "quickfix",
      appliedActions: [{ title: "stored fixture fix", kind: "quickfix" }],
      text: "// fixed\nx = 1\n",
    });
    expect(readFileSync(path.join(workspace, "sample.py"), "utf8")).toBe("x = 1\n");
  });

  it("refuses overlapping edits instead of corrupting the file", async () => {
    const workspace = makeWorkspace();
    await expect(
      runFix(
        fixtureServer("overlapping-edits", { pushDiagnosticsGraceMs: 100 }),
        { path: "sample.py" },
        3000,
        undefined,
        statusContext(workspace),
        "lsp",
      ),
    ).rejects.toThrow(/overlapping code-action edits/);
    expect(readFileSync(path.join(workspace, "sample.py"), "utf8")).toBe("x = 1\n");
  });

  it("rejects files outside the server's extensions or the workspace", async () => {
    const workspace = makeWorkspace();
    writeFileSync(path.join(workspace, "notes.md"), "text\n");
    const ctx = statusContext(workspace);
    await expect(
      runFix(fixtureServer("code-action"), { path: "notes.md" }, 3000, undefined, ctx, "lsp"),
    ).rejects.toThrow(/supported file/);
    await expect(
      runFix(fixtureServer("code-action"), { path: "../outside.py" }, 3000, undefined, ctx, "lsp"),
    ).rejects.toThrow(/escapes workspace root/);
  });
});
