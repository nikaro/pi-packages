import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { LspClient } from "../client.ts";
import type { Server } from "../config.ts";
import type { ContainerTarget } from "../types.ts";
import { collectWorkspaceEdits } from "../text-edits.ts";

const FIXTURE = new URL("fixtures/lsp-server.mjs", import.meta.url).pathname;
const FIXTURE_PATH = path.resolve(FIXTURE);

const workspaces: string[] = [];

afterEach(() => {
  for (const workspace of workspaces.splice(0)) {
    rmSync(workspace, { recursive: true, force: true });
  }
});

function makeWorkspace() {
  const workspace = mkdtempSync(path.join(os.tmpdir(), "pi-lsp-client-"));
  workspaces.push(workspace);
  const file = path.join(workspace, "sample.py");
  writeFileSync(file, "x = 1\n");
  return { workspace, file, uri: pathToFileURL(file).href };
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

async function startClient(
  scenario: string,
  overrides: Partial<Server> = {},
  timeoutMs = 3000,
  container?: ContainerTarget,
) {
  const { workspace, file, uri } = makeWorkspace();
  const client = new LspClient(fixtureServer(scenario, overrides), workspace, timeoutMs, container);
  await client.start();
  await client.initialize(workspace);
  client.didOpen(uri, "x = 1\n", "python");
  return { client, workspace, file, uri };
}

describe("LspClient diagnostics", () => {
  it("pulls diagnostics when the server advertises diagnosticProvider", async () => {
    const { client, uri } = await startClient("pull");
    expect(await client.diagnostics(uri)).toMatchObject([{ message: "pull diagnostic" }]);
    await client.shutdown();
  });

  it("waits for published diagnostics from push-only servers", async () => {
    const { client, uri } = await startClient("push", { diagnosticsSettleMs: 50 });
    expect(await client.diagnostics(uri)).toMatchObject([{ message: "push diagnostic" }]);
    await client.shutdown();
  });

  it("settles push diagnostics after the publication quiet period", async () => {
    const { client, uri } = await startClient("push-sequence", { diagnosticsSettleMs: 120 });
    const diagnostics = await client.diagnostics(uri);
    expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual(["first", "second"]);
    await client.shutdown();
  });

  it("returns the fallback after the push grace period for silent servers", async () => {
    const { client, uri } = await startClient("push-silent", { pushDiagnosticsGraceMs: 120 });
    const started = Date.now();
    expect(await client.diagnostics(uri)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
    await client.shutdown();
  });

  it(
    "times out for silent push-only servers without a grace period",
    { timeout: 20_000 },
    async () => {
      const { client, uri } = await startClient("push-silent", {}, 3000);
      await expect(client.diagnostics(uri)).rejects.toThrow(/did not return diagnostics/);
      await client.shutdown();
    },
  );

  it("waits for a newer push publication after an empty pull result", async () => {
    const { client, uri } = await startClient("pull-empty-then-push", {
      pullDiagnosticsGraceMs: 200,
    });
    expect(await client.diagnostics(uri)).toMatchObject([{ message: "late pull diagnostic" }]);
    await client.shutdown();
  });

  it("matches diagnostics published under an alternate URI encoding", async () => {
    const { client, uri } = await startClient("alternate-uri-encoding", {
      diagnosticsSettleMs: 50,
    });
    expect(await client.diagnostics(uri)).toMatchObject([
      { message: "alternate uri encoding diagnostic" },
    ]);
    await client.shutdown();
  });

  it("times out pull requests that never receive a response", { timeout: 20_000 }, async () => {
    const { client, uri } = await startClient("hang-diagnostic", {}, 3000);
    await expect(client.diagnostics(uri)).rejects.toThrow(/timed out/);
    await client.shutdown();
  });

  it("rejects pending requests when the server exits", async () => {
    const { client, uri } = await startClient("crash-on-open");
    await expect(client.diagnostics(uri)).rejects.toThrow(/exited before response/);
    await client.shutdown();
  });
});

describe("LspClient confirmDiagnostics", () => {
  it("waits for the publication matching a non-empty pull", async () => {
    const { client, uri } = await startClient("pull-confirm");
    const pulled = await client.diagnostics(uri);
    const started = Date.now();
    await client.confirmDiagnostics(uri, pulled);
    expect(Date.now() - started).toBeGreaterThanOrEqual(40);
    await client.shutdown();
  });

  it("resolves immediately when a matching publication already arrived", async () => {
    const { client, uri } = await startClient("pull-confirm");
    const pulled = await client.diagnostics(uri);
    await client.confirmDiagnostics(uri, pulled);
    const started = Date.now();
    await client.confirmDiagnostics(uri, pulled);
    expect(Date.now() - started).toBeLessThan(40);
    await client.shutdown();
  });

  it(
    "resolves anyway when no matching publication arrives before the grace",
    { timeout: 10_000 },
    async () => {
      const { client, uri } = await startClient("pull");
      const pulled = await client.diagnostics(uri);
      const started = Date.now();
      await expect(client.confirmDiagnostics(uri, pulled)).resolves.toBeUndefined();
      expect(Date.now() - started).toBeGreaterThanOrEqual(2500);
      await client.shutdown();
    },
  );

  it("skips the wait for an empty pull result", async () => {
    const { client, uri } = await startClient("pull-empty-then-push");
    const pulled = await client.diagnostics(uri);
    const started = Date.now();
    await client.confirmDiagnostics(uri, pulled);
    expect(Date.now() - started).toBeLessThan(40);
    await client.shutdown();
  });
});

describe("LspClient code actions", () => {
  it("resolves deferred edits when the server advertises resolveProvider", async () => {
    const { client, uri } = await startClient("code-action");
    const actions = await client.codeActions(uri, "x = 1\n", [], "source.fixAll");
    expect(actions).toHaveLength(1);
    expect(actions[0].edit).toBeUndefined();
    const [resolved] = await client.resolveActions(actions);
    expect(collectWorkspaceEdits(resolved.edit, uri)).toMatchObject([{ newText: "// fixed\n" }]);
    await client.shutdown();
  });

  it("keeps literal actions without resolving when resolveProvider is absent", async () => {
    const { client, uri } = await startClient("code-action-literal");
    const actions = await client.codeActions(uri, "x = 1\n", [], "source.fixAll");
    const [resolved] = await client.resolveActions(actions);
    expect(resolved.title).toBe("literal fixture fix");
    expect(collectWorkspaceEdits(resolved.edit, uri)).toHaveLength(1);
    await client.shutdown();
  });
});

describe("LspClient server requests", () => {
  it("answers workspace/configuration with the server initialization values", async () => {
    const { client, uri } = await startClient("configuration", {
      initialization: { ruff: { lineLength: 88 } },
    });
    const diagnostics = await client.diagnostics(uri);
    expect(diagnostics[0].message).toBe(
      `configuration:${JSON.stringify([{ lineLength: 88 }, { ruff: { lineLength: 88 } }])}`,
    );
    await client.shutdown();
  });
});

describe("LspClient container mode", () => {
  it("spawns the server through the container runtime when a target is set", async () => {
    const runtime = path.resolve(new URL("fixtures/fake-runtime.sh", import.meta.url).pathname);
    chmodSync(runtime, 0o755);
    const { client, uri } = await startClient("pull", {}, 3000, {
      runtime,
      name: "test-container",
    });
    expect(await client.diagnostics(uri)).toMatchObject([{ message: "pull diagnostic" }]);
    await client.shutdown();
  });

  it(
    "surfaces container stderr when the command is missing in the container",
    { timeout: 20_000 },
    async () => {
      const runtime = path.resolve(new URL("fixtures/fake-runtime.sh", import.meta.url).pathname);
      chmodSync(runtime, 0o755);
      const client = new LspClient(
        fixtureServer("pull", { command: ["definitely-missing-in-container"] }),
        makeWorkspace().workspace,
        3000,
        { runtime, name: "test-container" },
      );
      await client.start();
      await expect(client.initialize("/tmp")).rejects.toThrow(
        /not found|exited before response|stdin write failed|timed out/,
      );
      await client.shutdown();
    },
  );
});

describe("LspClient shutdown", () => {
  it("kills a server that ignores the exit notification and SIGTERM", async () => {
    const { client } = await startClient("hang-shutdown");
    const started = Date.now();
    await client.shutdown();
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
