import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIG_FILE_NAME, DEFAULT_SERVERS, loadRuntime } from "../config.ts";

let workspace: string;
let agentDir: string;

beforeEach(() => {
  workspace = mkdtempSync(path.join(os.tmpdir(), "pi-lsp-config-"));
  agentDir = mkdtempSync(path.join(os.tmpdir(), "pi-lsp-agent-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
});

afterEach(() => {
  delete process.env.PI_CODING_AGENT_DIR;
  rmSync(workspace, { recursive: true, force: true });
  rmSync(agentDir, { recursive: true, force: true });
});

function writeProjectConfig(config: unknown) {
  mkdirSync(path.join(workspace, ".pi"));
  writeFileSync(path.join(workspace, ".pi", CONFIG_FILE_NAME), JSON.stringify(config));
}

function writeUserConfig(config: unknown) {
  writeFileSync(path.join(agentDir, CONFIG_FILE_NAME), JSON.stringify(config));
}

describe("loadRuntime defaults", () => {
  it("uses the built-in catalog without config files", () => {
    const { servers, timeoutMs } = loadRuntime(workspace);
    expect(servers.map((server) => server.name)).toEqual([
      "typescript",
      "ty",
      "ruff",
      "gopls",
      "golangci-lint",
      "rust-analyzer",
      "tofu-ls",
      "rumdl",
      "yaml",
    ]);
    expect(servers.every((server) => server.isDefault)).toBe(true);
    expect(timeoutMs).toBe(20_000);
  });

  it("catalog entries carry command, extensions and skip directories", () => {
    const { servers } = loadRuntime(workspace);
    const typescript = servers.find((server) => server.name === "typescript");
    expect(typescript?.command).toEqual(["tsc", "--lsp", "--stdio"]);
    expect(typescript?.extensions).toContain(".tsx");

    const rustAnalyzer = servers.find((server) => server.name === "rust-analyzer");
    expect(rustAnalyzer?.pullDiagnosticsGraceMs).toBe(5_000);

    const gopls = servers.find((server) => server.name === "gopls");
    expect(gopls?.initialization).toEqual({ pullDiagnostics: true });

    const golangciLint = servers.find((server) => server.name === "golangci-lint");
    expect(golangciLint?.command).toEqual(["golangci-lint-langserver"]);
    expect(golangciLint?.initialization).toEqual({
      command: [
        "golangci-lint",
        "run",
        "--output.json.path=stdout",
        "--show-stats=false",
        "--issues-exit-code=1",
      ],
    });

    const tofu = servers.find((server) => server.name === "tofu-ls");
    expect(tofu?.skipDirectories.has(".terraform")).toBe(true);
    expect(tofu?.skipDirectories.has("node_modules")).toBe(true);
  });

  it("matches DEFAULT_SERVERS to the exported catalog", () => {
    expect(loadRuntime(workspace).servers).toEqual(DEFAULT_SERVERS);
  });
});

describe("loadRuntime config precedence", () => {
  it("user config replaces the catalog entirely", () => {
    writeUserConfig({ ruff: { command: ["ruff", "server"], extensions: ["py"] } });
    const { servers } = loadRuntime(workspace, { projectTrusted: false });
    expect(servers).toHaveLength(1);
    expect(servers[0]).toMatchObject({ name: "ruff", isDefault: false, extensions: [".py"] });
  });

  it("trusted project config wins over user config", () => {
    writeUserConfig({ ruff: { command: ["user"], extensions: [".py"] } });
    writeProjectConfig({ ty: { command: ["project"], extensions: [".py"] } });
    const { servers } = loadRuntime(workspace, { projectTrusted: true });
    expect(servers).toHaveLength(1);
    expect(servers[0].command).toEqual(["project"]);
  });

  it("project config is ignored for untrusted projects", () => {
    writeProjectConfig({ ty: { command: ["project"], extensions: [".py"] } });
    const { servers } = loadRuntime(workspace, { projectTrusted: false });
    expect(servers.every((server) => server.isDefault)).toBe(true);
  });

  it("wrapper shape adds a global timeout", () => {
    writeUserConfig({
      timeout: 5000,
      servers: { ruff: { command: ["ruff"], extensions: [".py"] } },
    });
    const { servers, timeoutMs } = loadRuntime(workspace);
    expect(timeoutMs).toBe(5000);
    expect(servers).toHaveLength(1);
  });

  it("parses env, initialization and grace options", () => {
    writeUserConfig({
      ruff: {
        command: ["ruff", "server"],
        extensions: [".py"],
        env: { LSP_LOG: "debug" },
        initialization: { settings: {} },
        skipDirectories: ["generated"],
        diagnosticsSettleMs: 250,
        pushDiagnosticsGraceMs: 1000,
        pullDiagnosticsGraceMs: 2000,
      },
    });
    const { servers } = loadRuntime(workspace);
    const ruff = servers[0];
    expect(ruff.env).toEqual({ LSP_LOG: "debug" });
    expect(ruff.initialization).toEqual({ settings: {} });
    expect(ruff.skipDirectories.has("generated")).toBe(true);
    expect(ruff.skipDirectories.has("node_modules")).toBe(true);
    expect(ruff.diagnosticsSettleMs).toBe(250);
    expect(ruff.pushDiagnosticsGraceMs).toBe(1000);
    expect(ruff.pullDiagnosticsGraceMs).toBe(2000);
  });
});

describe("loadRuntime validation errors", () => {
  const cases: Array<[string, unknown, RegExp]> = [
    ["non-object config", [1], /must be a JSON object/],
    [
      "command not strings",
      { ruff: { command: ["ruff", 1], extensions: [".py"] } },
      /\.command must be an array of strings/,
    ],
    [
      "extensions not strings",
      { ruff: { command: ["ruff"], extensions: "py" } },
      /\.extensions must be an array of strings/,
    ],
    [
      "negative settle",
      { ruff: { command: ["ruff"], extensions: [".py"], diagnosticsSettleMs: -1 } },
      /must be a positive number/,
    ],
    [
      "skipDirectories with separator",
      { ruff: { command: ["ruff"], extensions: [".py"], skipDirectories: ["a/b"] } },
      /without path separators/,
    ],
    ["timeout without servers", { timeout: 1000 }, /timeout requires the wrapper shape/],
    [
      "reserved servers key",
      { servers: { command: ["ruff"], extensions: [".py"] } },
      /reserved top-level key 'servers'/,
    ],
    ["servers not a map", { servers: [1] }, /\.servers must be a JSON object/],
    ["bad timeout", { timeout: 0, servers: {} }, /timeout must be a positive number/],
  ];

  for (const [name, config, error] of cases) {
    it(`rejects ${name}`, () => {
      writeUserConfig(config);
      expect(() => loadRuntime(workspace)).toThrow(error);
    });
  }
});
