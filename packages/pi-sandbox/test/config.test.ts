import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, getConfigPaths, mergeConfigLayers } from "../src/config.ts";

describe("mergeConfigLayers", () => {
  it("uses defaults for omitted settings", () => {
    const merged = mergeConfigLayers(DEFAULT_CONFIG, {}, {});
    expect(merged.enabled).toBe(true);
    expect(merged.sandboxUserShell).toBe(false);
  });

  it("combines configured arrays and deduplicates entries", () => {
    const merged = mergeConfigLayers(
      DEFAULT_CONFIG,
      {
        network: {
          allowedDomains: ["global.example.com", "shared.example.com"],
          deniedDomains: ["blocked.example.com"],
          allowUnixSockets: ["/global.sock"],
        },
        filesystem: {
          allowRead: ["/global", "/shared"],
          denyWrite: ["global.key"],
        },
      },
      {
        network: {
          allowedDomains: ["project.example.com", "shared.example.com"],
          deniedDomains: ["project-blocked.example.com"],
          allowUnixSockets: ["/project.sock"],
        },
        filesystem: {
          allowRead: ["/project", "/shared"],
          denyWrite: ["project.key"],
        },
      },
    );

    expect(merged.network?.allowedDomains).toEqual([
      "global.example.com",
      "shared.example.com",
      "project.example.com",
    ]);
    expect(merged.network?.deniedDomains).toEqual([
      "blocked.example.com",
      "project-blocked.example.com",
    ]);
    expect(merged.network?.allowUnixSockets).toEqual(["/global.sock", "/project.sock"]);
    expect(merged.filesystem?.allowRead).toEqual(["/global", "/shared", "/project"]);
    expect(merged.filesystem?.denyWrite).toEqual(["global.key", "project.key"]);
  });

  it("ignores malformed permission arrays", () => {
    const merged = mergeConfigLayers(
      DEFAULT_CONFIG,
      { filesystem: { denyWrite: "*.key" as unknown as string[] } },
      {},
    );

    expect(merged.filesystem?.denyWrite).toEqual(DEFAULT_CONFIG.filesystem?.denyWrite);
  });

  it("uses defaults only for arrays not configured by either file", () => {
    const merged = mergeConfigLayers(
      DEFAULT_CONFIG,
      {
        enabled: false,
        sandboxUserShell: false,
        filesystem: { allowWrite: [] },
      },
      {
        enabled: true,
        sandboxUserShell: true,
        allowAppleEvents: true,
      },
    );

    expect(merged.enabled).toBe(true);
    expect(merged.sandboxUserShell).toBe(true);
    expect(merged.allowAppleEvents).toBe(true);
    expect(merged.filesystem?.allowWrite).toEqual([]);
    expect(merged.filesystem?.allowRead).toEqual(DEFAULT_CONFIG.filesystem?.allowRead);
    expect(merged.network?.allowedDomains).toEqual(DEFAULT_CONFIG.network?.allowedDomains);
  });
});

describe("getConfigPaths", () => {
  it("uses Pi's configured agent directory", () => {
    const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = "/tmp/custom-pi-agent";
    try {
      expect(getConfigPaths("/workspace")).toEqual({
        globalPath: "/tmp/custom-pi-agent/sandbox.json",
        projectPath: "/workspace/.pi/sandbox.json",
      });
    } finally {
      if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
    }
  });
});
