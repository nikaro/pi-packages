import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { languageIdFor, type Server } from "./config.ts";
import { LspClient } from "./client.ts";
import { collectSupportedFiles, resolveRoot, resolveSupportedFile } from "./files.ts";
import { applyTextEdits, collectWorkspaceEdits, hasOverlappingTextEdits } from "./text-edits.ts";
import type {
  CodeAction,
  ContainerTarget,
  DiagnosticEntry,
  LspTextEdit,
  StatusContext,
} from "./types.ts";

export const DEFAULT_FILE_LIMIT = 50;

export async function runDiagnostics(
  server: Server,
  params: { root?: string; paths?: string[]; limit?: number; files?: string[] },
  timeoutMs: number,
  signal: AbortSignal | undefined,
  ctx: StatusContext,
  statusKey: string,
  container?: ContainerTarget,
) {
  throwIfAborted(signal, server);
  const root = resolveRoot(ctx.cwd, params.root);
  const command = server.command;
  const files =
    params.files ??
    collectSupportedFiles(server, root, params.paths, params.limit ?? DEFAULT_FILE_LIMIT);
  if (files.length === 0) {
    return textResult(`${server.name} LSP found no supported files to check.`, {
      root,
      command,
      files: [],
      summary: { files: 0, diagnostics: 0 },
    });
  }

  return withLspClient(
    server,
    root,
    timeoutMs,
    signal,
    ctx,
    statusKey,
    "diagnostics",
    container,
    async (client) => {
      const openedFiles: Array<{ file: string; uri: string }> = [];
      try {
        for (const file of files) {
          throwIfAborted(signal, server);
          const uri = pathToFileURL(file).href;
          const text = readFileSync(file, "utf8");
          client.didOpen(uri, text, languageIdFor(file));
          openedFiles.push({ file, uri });
        }

        const entries: DiagnosticEntry[] = await Promise.all(
          openedFiles.map(async ({ file, uri }) => ({
            path: path.relative(root, file) || file,
            uri,
            diagnostics: await client.diagnostics(uri),
          })),
        );
        throwIfAborted(signal, server);
        return textResult(formatDiagnostics(server, entries), {
          root,
          command,
          files: entries,
          summary: summarize(entries),
        });
      } finally {
        for (const { uri } of openedFiles) client.didClose(uri);
      }
    },
  );
}

export async function runFix(
  server: Server,
  params: { root?: string; path: string; kind?: string; write?: boolean },
  timeoutMs: number,
  signal: AbortSignal | undefined,
  ctx: StatusContext,
  statusKey: string,
  container?: ContainerTarget,
) {
  throwIfAborted(signal, server);
  const root = resolveRoot(ctx.cwd, params.root);
  const file = resolveSupportedFile(server, root, params.path);
  const actionKind = params.kind?.trim() || "source.fixAll";

  return withLspClient(
    server,
    root,
    timeoutMs,
    signal,
    ctx,
    statusKey,
    "fix",
    container,
    async (client) => {
      const uri = pathToFileURL(file).href;
      const text = readFileSync(file, "utf8");
      client.didOpen(uri, text, languageIdFor(file));
      let resolvedActions: CodeAction[];
      let selectedActions: CodeAction[];
      let edits: LspTextEdit[];
      let newText: string;
      try {
        const diagnostics = await client.diagnostics(uri);
        throwIfAborted(signal, server);
        // Analyzer quickfixes are matched against the diagnostics the server
        // stored on publication, which can trail the pull result by seconds;
        // give the publication a bounded window to catch up first.
        await client.confirmDiagnostics(uri, diagnostics);
        const actions = await client.codeActions(uri, text, diagnostics, actionKind);
        throwIfAborted(signal, server);
        resolvedActions = await client.resolveActions(actions);
        throwIfAborted(signal, server);
        selectedActions = selectCodeActions(resolvedActions, actionKind);
        edits = selectedActions.flatMap((action) => collectWorkspaceEdits(action.edit, uri));
        if (hasOverlappingTextEdits(text, edits)) {
          const relativePath = path.relative(root, file) || file;
          throw new Error(
            `${server.name} LSP returned overlapping code-action edits for ${relativePath}; ` +
              "use a narrower action kind.",
          );
        }
        newText = applyTextEdits(text, edits);
      } finally {
        client.didClose(uri);
      }
      const changed = newText !== text;

      throwIfAborted(signal, server);
      if (params.write && changed) writeFileSync(file, newText);

      return textResult(formatEditSummary(server, root, file, changed, params.write, newText), {
        path: path.relative(root, file) || file,
        uri,
        changed,
        write: params.write ?? false,
        kind: actionKind,
        actions: resolvedActions.map(({ title, kind }) => ({ title, kind })),
        appliedActions: selectedActions.map(({ title, kind }) => ({ title, kind })),
        edits,
        text: params.write ? undefined : newText,
      });
    },
  );
}

async function withLspClient<T>(
  server: Server,
  root: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  ctx: StatusContext,
  statusKey: string,
  activity: "diagnostics" | "fix",
  container: ContainerTarget | undefined,
  operation: (client: LspClient) => Promise<T>,
): Promise<T> {
  throwIfAborted(signal, server);
  const client = new LspClient(server, root, timeoutMs, container);
  const abort = () => client.close();
  signal?.addEventListener("abort", abort, { once: true });
  let cleanupFailure: { error: unknown } | undefined;
  let result: T;
  try {
    setStatus(ctx, statusKey, `${server.name} ${activity}`);
    throwIfAborted(signal, server);
    await client.start();
    throwIfAborted(signal, server);
    await client.initialize(root);
    throwIfAborted(signal, server);
    result = await operation(client);
  } finally {
    clearStatus(ctx, statusKey);
    try {
      await client.shutdown();
    } catch (error) {
      cleanupFailure = { error };
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
  // An operation rejection already propagates through finally and remains primary.
  if (cleanupFailure) throw cleanupFailure.error;
  throwIfAborted(signal, server);
  return result;
}

function setStatus(ctx: StatusContext, statusKey: string, value: string) {
  try {
    ctx.ui.setStatus(statusKey, value);
  } catch {
    // UI may be unavailable during teardown; status is best effort.
  }
}

export function clearStatus(ctx: StatusContext, statusKey: string) {
  try {
    ctx.ui.setStatus(statusKey, undefined);
  } catch {
    // UI may be unavailable during teardown; it must never bypass resource cleanup.
  }
}

function selectCodeActions(actions: CodeAction[], requestedKind: string) {
  return actions.filter(
    (action) => action.kind === requestedKind || action.kind?.startsWith(`${requestedKind}.`),
  );
}

function formatDiagnostics(server: Server, entries: DiagnosticEntry[]) {
  const lines = entries.flatMap((entry) => {
    if (entry.diagnostics.length === 0) return [`${entry.path}: no diagnostics`];

    return entry.diagnostics.map((diagnostic) => {
      const line = diagnostic.range.start.line + 1;
      const column = diagnostic.range.start.character + 1;
      const severity = severityName(diagnostic.severity);
      const source = diagnostic.source ?? server.name;
      const code = diagnostic.code === undefined ? "" : ` ${diagnostic.code}`;
      return `${entry.path}:${line}:${column}: ${severity} ${source}${code}: ${diagnostic.message}`;
    });
  });

  const summary = summarize(entries);
  return [
    `${server.name} LSP diagnostics: ${summary.diagnostics} diagnostic(s) across ${summary.files} file(s).`,
    "",
    ...lines,
  ].join("\n");
}

function formatEditSummary(
  server: Server,
  root: string,
  file: string,
  changed: boolean,
  write: boolean | undefined,
  text: string,
) {
  const relativePath = path.relative(root, file) || file;
  const status = changed ? (write ? "updated" : "computed changes for") : "left unchanged";
  const summary = `${server.name} LSP fix ${status} ${relativePath}.`;
  if (write || !changed) return summary;
  return `${summary}\n\n${text}`;
}

function summarize(entries: DiagnosticEntry[]) {
  return {
    files: entries.length,
    diagnostics: entries.reduce((total, entry) => total + entry.diagnostics.length, 0),
  };
}

function severityName(severity: number | undefined) {
  if (severity === 1) return "error";
  if (severity === 2) return "warning";
  if (severity === 3) return "info";
  if (severity === 4) return "hint";
  return "diagnostic";
}

function throwIfAborted(signal: AbortSignal | undefined, server: Server) {
  if (signal?.aborted) throw new Error(`${server.name} LSP request aborted.`);
}

export function textResult<T>(text: string, details: T) {
  return {
    content: [{ type: "text" as const, text }],
    details,
  };
}
