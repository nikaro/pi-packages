import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";

export const CONFIG_FILE_NAME = "lsp.json";
export const DEFAULT_TIMEOUT_MS = 20_000;

const COMMON_SKIP_DIRECTORIES = [
  ".git",
  ".hg",
  ".mypy_cache",
  ".next",
  ".nuxt",
  ".output",
  ".ruff_cache",
  ".svelte-kit",
  ".tox",
  ".venv",
  "__pycache__",
  "coverage",
  "dist",
  "node_modules",
  "out",
  "target",
  "vendor",
  "venv",
];

function skipDirectories(extra?: string[]) {
  return new Set([...COMMON_SKIP_DIRECTORIES, ...(extra ?? [])]);
}

export interface Server {
  name: string;
  command: string[];
  extensions: string[];
  env?: Record<string, string>;
  initialization?: Record<string, unknown>;
  skipDirectories: Set<string>;
  isDefault: boolean;
  /** Quiet period in ms after the latest push-diagnostics publication. */
  diagnosticsSettleMs?: number;
  /** Maximum wait for a push-only server that publishes nothing for a clean document. */
  pushDiagnosticsGraceMs?: number;
  /** Maximum wait for a newer push publication after an empty pull result. */
  pullDiagnosticsGraceMs?: number;
}

export interface LspConfig {
  timeout?: number;
  servers: Server[];
}

export const DEFAULT_SERVERS: Server[] = [
  {
    name: "typescript",
    command: ["tsc", "--lsp", "--stdio"],
    extensions: [".js", ".jsx", ".ts", ".tsx", ".mts", ".cts"],
    skipDirectories: skipDirectories(),
    isDefault: true,
  },
  {
    name: "ty",
    command: ["ty", "server"],
    extensions: [".py", ".pyi"],
    skipDirectories: skipDirectories(),
    isDefault: true,
  },
  {
    name: "ruff",
    command: ["ruff", "server"],
    extensions: [".py", ".pyi"],
    skipDirectories: skipDirectories(),
    isDefault: true,
  },
  {
    name: "gopls",
    command: ["gopls"],
    extensions: [".go"],
    // gopls advertises pull diagnostics only when this setting is on. The
    // pull path answers synchronously with full analysis results; over push,
    // gopls publishes an empty set first and holds Hint-severity diagnostics
    // (modernizers) back long enough to race the settle window.
    initialization: { pullDiagnostics: true },
    skipDirectories: skipDirectories(),
    isDefault: true,
  },
  {
    name: "golangci-lint",
    command: ["golangci-lint-langserver"],
    extensions: [".go"],
    // golangci-lint-langserver runs the command from initializationOptions;
    // without it, the first didOpen panics on the empty command slice.
    initialization: {
      command: [
        "golangci-lint",
        "run",
        "--output.json.path=stdout",
        "--show-stats=false",
        "--issues-exit-code=1",
      ],
    },
    skipDirectories: skipDirectories(),
    isDefault: true,
  },
  {
    name: "rust-analyzer",
    command: ["rust-analyzer"],
    extensions: [".rs"],
    skipDirectories: skipDirectories(),
    isDefault: true,
    // rust-analyzer can return an empty pull result before its initial analysis
    // publishes the real diagnostics.
    pullDiagnosticsGraceMs: 5_000,
  },
  {
    name: "tofu-ls",
    command: ["tofu-ls", "serve"],
    extensions: [".tf", ".tofu", ".tfvars"],
    skipDirectories: skipDirectories([".terraform"]),
    isDefault: true,
  },
  {
    name: "rumdl",
    command: ["rumdl", "server"],
    extensions: [".md"],
    skipDirectories: skipDirectories(),
    isDefault: true,
  },
  {
    name: "yaml",
    command: ["yaml-language-server", "--stdio"],
    extensions: [".yaml", ".yml"],
    skipDirectories: skipDirectories(),
    isDefault: true,
  },
];

export interface LoadRuntimeOptions {
  projectTrusted?: boolean;
}

export function loadRuntime(cwd = process.cwd(), options: LoadRuntimeOptions = {}) {
  const config = loadConfig(cwd, options.projectTrusted === true);
  return {
    servers: config.servers,
    timeoutMs: config.timeout ?? DEFAULT_TIMEOUT_MS,
  };
}

export function loadConfig(cwd: string, projectTrusted: boolean): LspConfig {
  if (projectTrusted) {
    const projectConfig = path.join(cwd, CONFIG_DIR_NAME, CONFIG_FILE_NAME);
    const configured = parseConfigFileIfPresent(projectConfig);
    if (configured) return configured;
  }

  const userConfig = path.join(getAgentDir(), CONFIG_FILE_NAME);
  const configured = parseConfigFileIfPresent(userConfig);
  if (configured) return configured;

  return { servers: DEFAULT_SERVERS };
}

function parseConfigFileIfPresent(filePath: string) {
  if (!existsSync(filePath)) return undefined;
  return normalizeConfig(JSON.parse(readFileSync(filePath, "utf8")), filePath);
}

function normalizeConfig(value: unknown, label: string): LspConfig {
  if (!isRecord(value) || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object mapping server names to LSP server config.`);
  }

  if ("servers" in value) {
    if (isServerEntry(value.servers)) {
      throw new Error(
        `${label} uses reserved top-level key 'servers'. Use the wrapper shape ` +
          `{ "servers": { "<name>": { "command": [...], "extensions": [...] } } }` +
          " or choose a different server name.",
      );
    }
    if (!isRecord(value.servers) || Array.isArray(value.servers)) {
      throw new Error(
        `${label}.servers must be a JSON object mapping server names to LSP server config.`,
      );
    }
    return {
      timeout: normalizeTimeout(value.timeout, label),
      servers: normalizeServerMap(value.servers, `${label}.servers`),
    };
  }

  if ("timeout" in value) {
    throw new Error(`${label}.timeout requires the wrapper shape with a servers object.`);
  }

  return { servers: normalizeServerMap(value, label) };
}

function normalizeServerMap(value: Record<string, unknown>, label: string) {
  return Object.entries(value).map(([name, server]) =>
    normalizeServer(name, server, `${label}.${name}`),
  );
}

function isServerEntry(value: unknown) {
  return isRecord(value) && (Array.isArray(value.command) || Array.isArray(value.extensions));
}

function normalizeServer(name: string, value: unknown, label: string): Server {
  if (!isRecord(value)) throw new Error(`${label} must be an object.`);
  const command = stringArrayField(value, "command", label);
  const extensions = stringArrayField(value, "extensions", label).map(normalizeExtension);
  return {
    name,
    command,
    extensions,
    env: optionalStringRecordField(value, "env", label),
    initialization: optionalRecordField(value, "initialization", label),
    skipDirectories: skipDirectories(optionalDirectoryNamesField(value, "skipDirectories", label)),
    isDefault: false,
    diagnosticsSettleMs: optionalPositiveNumberField(value, "diagnosticsSettleMs", label),
    pushDiagnosticsGraceMs: optionalPositiveNumberField(value, "pushDiagnosticsGraceMs", label),
    pullDiagnosticsGraceMs: optionalPositiveNumberField(value, "pullDiagnosticsGraceMs", label),
  };
}

function normalizeTimeout(value: unknown, label: string) {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label}.timeout must be a positive number.`);
  }
  return value;
}

export function isSupportedFile(server: Server, filePath: string) {
  return server.extensions.includes(path.extname(filePath));
}

const LANGUAGE_IDS: Record<string, string> = {
  ".cjs": "javascript",
  ".cts": "typescript",
  ".go": "go",
  ".js": "javascript",
  ".jsx": "javascriptreact",
  ".md": "markdown",
  ".mts": "typescript",
  ".py": "python",
  ".pyi": "python",
  ".rs": "rust",
  ".tf": "opentofu",
  ".tfvars": "opentofu-vars",
  ".tofu": "opentofu",
  ".ts": "typescript",
  ".tsx": "typescriptreact",
  ".yaml": "yaml",
  ".yml": "yaml",
};

export function languageIdFor(filePath: string) {
  const extension = path.extname(filePath);
  return LANGUAGE_IDS[extension] ?? extension.slice(1);
}

function normalizeExtension(extension: string) {
  return extension.startsWith(".") ? extension : `.${extension}`;
}

function stringArrayField(value: Record<string, unknown>, field: string, label: string) {
  const fieldValue = value[field];
  if (!Array.isArray(fieldValue) || !fieldValue.every((item) => typeof item === "string")) {
    throw new Error(`${label}.${field} must be an array of strings.`);
  }
  return fieldValue;
}

function optionalPositiveNumberField(value: Record<string, unknown>, field: string, label: string) {
  const fieldValue = value[field];
  if (fieldValue === undefined) return undefined;
  if (typeof fieldValue !== "number" || !Number.isFinite(fieldValue) || fieldValue <= 0) {
    throw new Error(`${label}.${field} must be a positive number.`);
  }
  return fieldValue;
}

function optionalStringRecordField(value: Record<string, unknown>, field: string, label: string) {
  const fieldValue = value[field];
  if (fieldValue === undefined) return undefined;
  if (!isRecord(fieldValue) || Array.isArray(fieldValue)) {
    throw new Error(`${label}.${field} must be an object with string values.`);
  }
  if (!Object.values(fieldValue).every((item) => typeof item === "string")) {
    throw new Error(`${label}.${field} must be an object with string values.`);
  }
  return fieldValue as Record<string, string>;
}

function optionalRecordField(value: Record<string, unknown>, field: string, label: string) {
  const fieldValue = value[field];
  if (fieldValue === undefined) return undefined;
  if (!isRecord(fieldValue) || Array.isArray(fieldValue)) {
    throw new Error(`${label}.${field} must be an object.`);
  }
  return fieldValue;
}

function optionalDirectoryNamesField(value: Record<string, unknown>, field: string, label: string) {
  const fieldValue = value[field];
  if (fieldValue === undefined) return undefined;
  if (!Array.isArray(fieldValue) || !fieldValue.every((item) => typeof item === "string")) {
    throw new Error(`${label}.${field} must be an array of directory names.`);
  }
  const names = fieldValue.map((item) => item.trim());
  if (
    names.some(
      (name) => !name || name === "." || name === ".." || name.includes("/") || name.includes("\\"),
    )
  ) {
    throw new Error(
      `${label}.${field} must contain non-empty directory names without path separators.`,
    );
  }
  return [...new Set(names)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
