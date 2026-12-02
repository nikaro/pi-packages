import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "../config.ts";
import { collectSupportedFiles } from "../files.ts";
import { selectDiagnosticRoutes, selectFixRoute } from "../routes.ts";

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pi-lsp-routes-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

// Custom servers (isDefault false) skip the command-availability filter, so
// routing tests stay independent of what is installed; availability tests
// override isDefault explicitly.
function server(name: string, extensions: string[], overrides: Partial<Server> = {}): Server {
  return {
    name,
    command: [name],
    extensions,
    skipDirectories: new Set(),
    isDefault: false,
    ...overrides,
  };
}

const MISSING_COMMAND = ["definitely-not-on-path-xyz"];

function touch(relativePath: string) {
  const filePath = path.join(root, relativePath);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, "x = 1\n");
  return filePath;
}

describe("selectDiagnosticRoutes", () => {
  it("routes files to every server matching the extension", () => {
    const a = touch("a.py");
    const ty = server("ty", [".py"]);
    const ruff = server("ruff", [".py"]);
    const { routes } = selectDiagnosticRoutes(root, [ty, ruff], {}, 50);
    expect(routes.map((route) => route.server.name).sort()).toEqual(["ruff", "ty"]);
    for (const route of routes) {
      expect(route.files).toEqual([a]);
      expect(route.reason).toBe(`${route.server.name} diagnostics`);
    }
  });

  it("shares one discovery between servers with the same file policy", () => {
    touch("a.py");
    const ty = server("ty", [".py"]);
    const ruff = server("ruff", [".py"], { skipDirectories: new Set() });
    const { routes } = selectDiagnosticRoutes(root, [ty, ruff], {}, 50);
    expect(routes[0].files).toBe(routes[1].files);
  });

  it("skips default servers whose command is missing, but keeps explicit selections", () => {
    touch("a.py");
    const absent = server("absent-lsp", [".py"], { command: MISSING_COMMAND, isDefault: true });
    const present = server("present", [".py"], { command: [process.execPath], isDefault: true });

    const skipped = selectDiagnosticRoutes(root, [absent, present], {}, 50);
    expect(skipped.routes.map((route) => route.server.name)).toEqual(["present"]);
    expect(skipped.skipped).toMatchObject([{ reason: "absent-lsp command missing" }]);

    const explicit = selectDiagnosticRoutes(root, [absent], { server: "absent-lsp" }, 50);
    expect(explicit.routes).toHaveLength(1);
    expect(explicit.skipped).toEqual([]);
  });

  it("never skips custom servers with missing commands", () => {
    touch("a.py");
    const custom = server("custom", [".py"], { command: MISSING_COMMAND });
    const { routes, skipped } = selectDiagnosticRoutes(root, [custom], {}, 50);
    expect(routes).toHaveLength(1);
    expect(skipped).toEqual([]);
  });

  it("passes the file limit through to discovery", () => {
    touch("a.py");
    touch("b.py");
    const ty = server("ty", [".py"]);
    const limited = selectDiagnosticRoutes(root, [ty], {}, 1);
    expect(limited.routes[0].files).toEqual(collectSupportedFiles(ty, root, undefined, 1));
  });

  it("throws when nothing matches and nothing was skipped", () => {
    touch("a.js");
    expect(() => selectDiagnosticRoutes(root, [server("ty", [".py"])], {}, 50)).toThrow(
      /No supported files found/,
    );
    expect(() =>
      selectDiagnosticRoutes(root, [server("ty", [".py"])], { paths: ["a.js"] }, 50),
    ).toThrow(/in requested paths/);
  });

  it("does not throw when every route was skipped for a missing command", () => {
    touch("a.py");
    const absent = server("absent-lsp", [".py"], { command: MISSING_COMMAND, isDefault: true });
    const { routes, skipped } = selectDiagnosticRoutes(root, [absent], {}, 50);
    expect(routes).toEqual([]);
    expect(skipped).toHaveLength(1);
  });

  it("throws for unknown and blank server selections", () => {
    touch("a.py");
    const ty = server("ty", [".py"]);
    expect(() => selectDiagnosticRoutes(root, [ty], { server: "gopls" }, 50)).toThrow(
      /Unknown LSP server/,
    );
    expect(() => selectDiagnosticRoutes(root, [ty], { server: "  " }, 50)).toThrow(
      /must not be blank/,
    );
  });
});

describe("selectFixRoute", () => {
  it("selects the single matching server", () => {
    touch("a.py");
    const ty = server("ty", [".py"]);
    const { route } = selectFixRoute(root, [ty], { path: "a.py" });
    expect(route.server).toBe(ty);
    expect(route.reason).toBe("ty fix");
  });

  it("requires an explicit server when several match", () => {
    touch("a.py");
    const servers = [server("ty", [".py"]), server("ruff", [".py"])];
    expect(() => selectFixRoute(root, servers, { path: "a.py" })).toThrow(
      /Multiple LSP servers support.*ty, ruff/,
    );
    const { route } = selectFixRoute(root, servers, { path: "a.py", server: "ruff" });
    expect(route.server.name).toBe("ruff");
  });

  it("throws for unsupported extensions and unknown servers", () => {
    touch("a.js");
    const ty = server("ty", [".py"]);
    expect(() => selectFixRoute(root, [ty], { path: "a.js" })).toThrow(/No fix route supports/);
    expect(() => selectFixRoute(root, [ty], { path: "a.js", server: "ty" })).toThrow(
      /for server 'ty'/,
    );
    expect(() => selectFixRoute(root, [ty], { path: "a.py", server: "gopls" })).toThrow(
      /Unknown LSP server/,
    );
  });
});
