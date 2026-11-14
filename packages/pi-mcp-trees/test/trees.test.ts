import { describe, expect, it } from "vitest";
import { contains, physicalPath, selectTreeServers } from "../trees.ts";

const HOME = "/home/user";

describe("contains", () => {
  it("matches the directory itself and subdirectories, not siblings", () => {
    expect(contains("/w", "/w")).toBe(true);
    expect(contains("/w", "/w/group1/proj1")).toBe(true);
    expect(contains("/w", "/workshop")).toBe(false);
    expect(contains("/w/group1", "/w/group2/proj1")).toBe(false);
  });
});

describe("physicalPath", () => {
  it("expands ~ and resolves relative paths", () => {
    expect(physicalPath("~/projects", HOME)).toBe(`${HOME}/projects`);
    expect(physicalPath("~", HOME)).toBe(HOME);
  });
});

describe("selectTreeServers", () => {
  const full = { command: "npx", args: ["-y", "server"] };

  it("selects servers of the cwd and its ancestors, deepest definition wins", () => {
    const raw = {
      "~/projects/work": { mcp1: full, mcp2: full },
      "~/projects/work/group1": { mcp3: full, mcp1: { command: "other" } },
      "~/projects/other": { mcp4: full },
    };
    const { servers, errors } = selectTreeServers(
      raw,
      "/home/user/projects/work/group1/proj1",
      HOME,
    );
    expect([...servers.keys()].sort()).toEqual(["mcp1", "mcp2", "mcp3"]);
    expect(servers.get("mcp1")).toEqual({ command: "other" });
    expect(errors).toEqual([]);
  });

  it("patches enabled, exposure, and toolExposure of a shallower definition", () => {
    const raw = {
      "~/work": { mcp1: full },
      "~/work/group2": { mcp1: { enabled: false, exposure: "direct" } },
    };
    const { servers, errors } = selectTreeServers(raw, "/home/user/work/group2/x", HOME);
    expect(servers.get("mcp1")).toEqual({ ...full, enabled: false, exposure: "direct" });
    expect(errors).toEqual([]);
  });

  it("rejects overrides without a shallower definition or with other fields", () => {
    const raw = {
      "~/work": { mcp1: full },
      "~/work/g": { mcp2: { enabled: false }, mcp1: { description: "d" } },
    };
    const { servers, errors } = selectTreeServers(raw, "/home/user/work/g", HOME);
    expect(servers.get("mcp1")).toEqual(full);
    expect(errors).toEqual([
      'server "mcp2" needs "command" or "url", or a shallower directory defining it',
      'server "mcp1": an override can only set enabled, exposure, toolExposure',
    ]);
  });

  it("reports malformed files and groups, and skips $-prefixed keys", () => {
    const { servers, errors } = selectTreeServers(
      { $schema: "https://x", "/nope": "text" },
      "/home/user",
      HOME,
    );
    expect(servers.size).toBe(0);
    expect(errors).toEqual(['"/nope": expected an object of MCP servers']);
    expect(selectTreeServers("nope", "/x", HOME).errors).toEqual([
      "expected an object mapping directories to MCP servers",
    ]);
  });
});
