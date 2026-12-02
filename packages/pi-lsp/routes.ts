import path from "node:path";
import { isSupportedFile, type Server } from "./config.ts";
import { commandExists, commandPathValue } from "./command.ts";
import { collectSupportedFiles, resolveRoot } from "./files.ts";

export type LspAction = "diagnostics" | "fix";

export interface DiagnosticRoute {
  server: Server;
  reason: string;
  files: string[];
}

export interface SingleFileRoute {
  server: Server;
  reason: string;
}

export interface DiagnosticRouteParams {
  root?: string;
  paths?: string[];
  limit?: number;
  server?: string | string[];
}

export interface SingleFileRouteParams {
  root?: string;
  path: string;
  server?: string;
}

export const SUPPORTED_SERVER_DESCRIPTION =
  "Supported LSP servers are defined by lsp.json config and selected by file extension.";

export function selectDiagnosticRoutes(
  cwd: string,
  servers: Server[],
  params: DiagnosticRouteParams,
  defaultLimit: number,
) {
  const root = resolveRoot(cwd, params.root);
  const candidates = filterServers(servers, params.server);
  const skipped: DiagnosticRoute[] = [];
  const runnableCandidates = params.server
    ? candidates
    : candidates.filter((server) => {
        if (!server.isDefault) return true;
        const command = server.command[0];
        if (commandExists(command, root, commandPathValue(server.env))) return true;
        skipped.push({ server, reason: `${server.name} command missing`, files: [] });
        return false;
      });

  const filesByPolicy = new Map<string, string[]>();
  const routes = runnableCandidates
    .map((server) => {
      const key = diagnosticFilePolicyKey(server);
      let files = filesByPolicy.get(key);
      if (!files) {
        files = collectSupportedFiles(server, root, params.paths, params.limit ?? defaultLimit);
        filesByPolicy.set(key, files);
      }
      return { server, reason: `${server.name} diagnostics`, files };
    })
    .filter((route) => route.files.length > 0);

  if (routes.length === 0 && skipped.length === 0) {
    const scope = params.paths?.length ? ` in requested paths: ${params.paths.join(", ")}` : "";
    throw new Error(`No supported files found${scope}. ${SUPPORTED_SERVER_DESCRIPTION}`);
  }

  return { root, routes, skipped };
}

export function selectFixRoute(cwd: string, servers: Server[], params: SingleFileRouteParams) {
  const root = resolveRoot(cwd, params.root);
  const file = path.resolve(root, params.path);
  const candidates = filterServers(servers, params.server).filter((server) =>
    isSupportedFile(server, file),
  );
  if (candidates.length === 0) throw unsupportedFileError("fix", params.path, params.server);
  if (!params.server && candidates.length > 1) {
    throw new Error(
      `Multiple LSP servers support ${params.path}: ${candidates.map((server) => server.name).join(", ")}. ` +
        "Specify the server parameter for lsp_fix.",
    );
  }
  const server = candidates[0];
  return {
    root,
    route: {
      server,
      reason: `${server.name} fix`,
    },
  };
}

function diagnosticFilePolicyKey(server: Server) {
  return JSON.stringify([
    server.extensions,
    [...server.skipDirectories].sort((left, right) => left.localeCompare(right)),
  ]);
}

function filterServers(servers: Server[], selected: string | string[] | undefined) {
  if (!selected) return servers;
  const names = [
    ...new Set((Array.isArray(selected) ? selected : [selected]).map((name) => name.trim())),
  ].filter((name) => name.length > 0);
  if (names.length === 0) throw new Error("LSP server parameter must not be blank.");
  const matched = servers.filter((server) => names.includes(server.name));
  const missing = names.filter((name) => !servers.some((server) => server.name === name));
  if (missing.length) {
    const configured = servers.map((server) => server.name).join(", ") || "none";
    throw new Error(
      `Unknown LSP server(s): ${missing.join(", ")}. Configured LSP servers: ${configured}. ` +
        "Omit the server parameter to select matching servers automatically.",
    );
  }
  return matched;
}

function unsupportedFileError(action: LspAction, filePath: string, server: string | undefined) {
  const override = server ? ` for server '${server}'` : "";
  return new Error(
    `No ${action} route supports ${filePath}${override}. ${SUPPORTED_SERVER_DESCRIPTION}`,
  );
}
