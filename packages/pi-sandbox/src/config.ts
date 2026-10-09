import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { FilesystemPathEntry, SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type SandboxConfig = Omit<SandboxRuntimeConfig, "network"> & {
  enabled?: boolean;
  sandboxUserShell?: boolean;
  network?: NonNullable<SandboxRuntimeConfig["network"]> & {
    allowUnauthenticatedSocksProxy?: boolean;
    /** Route ordinary `ssh` commands through the sandbox SOCKS proxy. */
    sshProxy?: boolean;
  };
};

type NetworkConfig = NonNullable<SandboxConfig["network"]>;
type FilesystemConfig = NonNullable<SandboxConfig["filesystem"]>;

export type SandboxConfigFile = Omit<Partial<SandboxConfig>, "network" | "filesystem"> & {
  network?: Partial<NetworkConfig>;
  filesystem?: Partial<FilesystemConfig>;
};

export const DEFAULT_CONFIG: SandboxConfig = {
  enabled: true,
  sandboxUserShell: false,
  enableWeakerNetworkIsolation: true,
  network: {
    allowUnauthenticatedSocksProxy: process.platform === "darwin",
    sshProxy: true,
    allowedDomains: [
      "npmjs.org",
      "*.npmjs.org",
      "registry.npmjs.org",
      "registry.yarnpkg.com",
      "pypi.org",
      "*.pypi.org",
      "github.com",
      "*.github.com",
      "api.github.com",
      "raw.githubusercontent.com",
    ],
    deniedDomains: [],
  },
  filesystem: {
    denyRead: ["/Users", "/home", "**/.env", "**/.env.*", "**/*.pem", "**/*.key"],
    allowRead: [".", "~/.config", "~/.local", "Library"],
    allowWrite: [".", "/tmp"],
    denyWrite: ["**/.env", "**/.env.*", "**/*.pem", "**/*.key"],
  },
};

function mergeObjects(base: SandboxConfig, overrides: SandboxConfigFile): SandboxConfig {
  return {
    ...base,
    ...overrides,
    network: overrides.network
      ? ({ ...base.network, ...overrides.network } as NetworkConfig)
      : base.network,
    filesystem: overrides.filesystem
      ? ({ ...base.filesystem, ...overrides.filesystem } as FilesystemConfig)
      : base.filesystem,
  };
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return undefined;
  return value;
}

function filesystemEntryArray(value: unknown): FilesystemPathEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: FilesystemPathEntry[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      entries.push(item);
    } else if (
      typeof item === "object" &&
      item !== null &&
      Object.keys(item).length === 2 &&
      typeof (item as { path?: unknown }).path === "string" &&
      (item as { literal?: unknown }).literal === true
    ) {
      entries.push({ path: (item as { path: string }).path, literal: true });
    } else {
      return undefined;
    }
  }
  return entries;
}

function mergeArray<T>(
  parse: (value: unknown) => T[] | undefined,
  fallback: T[] | undefined,
  globalValue: unknown,
  projectValue: unknown,
): T[] | undefined {
  const globalEntries = parse(globalValue);
  const projectEntries = parse(projectValue);
  if (globalEntries === undefined && projectEntries === undefined) return fallback;
  return [...new Set([...(globalEntries ?? []), ...(projectEntries ?? [])])];
}

export function mergeConfigLayers(
  defaults: SandboxConfig,
  globalConfig: SandboxConfigFile,
  projectConfig: SandboxConfigFile,
): SandboxConfig {
  const merged = mergeObjects(mergeObjects(defaults, globalConfig), projectConfig);

  return {
    ...merged,
    network: {
      ...merged.network,
      allowedDomains:
        mergeArray(
          stringArray,
          defaults.network?.allowedDomains,
          globalConfig.network?.allowedDomains,
          projectConfig.network?.allowedDomains,
        ) ?? [],
      deniedDomains:
        mergeArray(
          stringArray,
          defaults.network?.deniedDomains,
          globalConfig.network?.deniedDomains,
          projectConfig.network?.deniedDomains,
        ) ?? [],
      allowUnixSockets: mergeArray(
        stringArray,
        defaults.network?.allowUnixSockets,
        globalConfig.network?.allowUnixSockets,
        projectConfig.network?.allowUnixSockets,
      ),
      allowMachLookup: mergeArray(
        stringArray,
        defaults.network?.allowMachLookup,
        globalConfig.network?.allowMachLookup,
        projectConfig.network?.allowMachLookup,
      ),
    },
    filesystem: {
      ...merged.filesystem,
      denyRead:
        mergeArray(
          filesystemEntryArray,
          defaults.filesystem?.denyRead,
          globalConfig.filesystem?.denyRead,
          projectConfig.filesystem?.denyRead,
        ) ?? [],
      allowRead: mergeArray(
        filesystemEntryArray,
        defaults.filesystem?.allowRead,
        globalConfig.filesystem?.allowRead,
        projectConfig.filesystem?.allowRead,
      ),
      allowWrite:
        mergeArray(
          filesystemEntryArray,
          defaults.filesystem?.allowWrite,
          globalConfig.filesystem?.allowWrite,
          projectConfig.filesystem?.allowWrite,
        ) ?? [],
      denyWrite:
        mergeArray(
          filesystemEntryArray,
          defaults.filesystem?.denyWrite,
          globalConfig.filesystem?.denyWrite,
          projectConfig.filesystem?.denyWrite,
        ) ?? [],
    },
  };
}

function readJsonConfig(configPath: string, warn: boolean): SandboxConfigFile {
  if (!existsSync(configPath)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, "utf-8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("configuration must be a JSON object");
    }
    return parsed as SandboxConfigFile;
  } catch (error) {
    if (warn) console.error(`Warning: Could not parse ${configPath}: ${String(error)}`);
    return {};
  }
}

export function getConfigPaths(cwd: string): { globalPath: string; projectPath: string } {
  return {
    globalPath: join(getAgentDir(), "sandbox.json"),
    projectPath: join(cwd, ".pi", "sandbox.json"),
  };
}

export function loadConfig(cwd: string, isProjectTrusted = true): SandboxConfig {
  const { globalPath, projectPath } = getConfigPaths(cwd);
  const globalConfig = readJsonConfig(globalPath, true);
  const projectConfig = isProjectTrusted ? readJsonConfig(projectPath, true) : {};
  return mergeConfigLayers(DEFAULT_CONFIG, globalConfig, projectConfig);
}
