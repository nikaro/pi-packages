/**
 * pi-lsp extension: `lsp_diagnostics` and `lsp_fix` tools. Configured language
 * servers run only while a tool call needs them and are shut down afterwards.
 */
import {
  defineTool,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  CONTAINER_SANDBOX_EVENT,
  type ContainerSandboxEvent,
} from "../pi-container/src/runtime.ts";
import { loadRuntime, type Server } from "./config.ts";
import { commandHint } from "./client.ts";
import { commandExists, commandPathValue } from "./command.ts";
import { selectDiagnosticRoutes, selectFixRoute } from "./routes.ts";
import { clearStatus, DEFAULT_FILE_LIMIT, runDiagnostics, runFix, textResult } from "./runner.ts";
import { createSessionScope, type SessionScope } from "./scope.ts";
import type { ContainerTarget } from "./types.ts";

const STATUS_KEY = "lsp";

const ServerParameter = Type.Optional(
  Type.Union([Type.String(), Type.Array(Type.String())], {
    description:
      "Optional configured LSP server name, or names for diagnostics. Defaults to all servers matching the file extension.",
  }),
);

const lspDiagnosticsTool = defineTool({
  name: "lsp_diagnostics",
  label: "LSP: Diagnostics",
  description: "Run diagnostics using configured, language-agnostic LSP server routes.",
  promptSnippet: "Get diagnostics from configured LSP servers selected by file extension",
  parameters: Type.Object({
    paths: Type.Optional(
      Type.Array(Type.String(), {
        description:
          "Files or directories to check. Defaults to the workspace root and routes by configured server extensions.",
      }),
    ),
    root: Type.Optional(
      Type.String({ description: "Workspace root for language servers. Defaults to cwd." }),
    ),
    limit: Type.Optional(
      Type.Number({ description: "Maximum files to open per selected server." }),
    ),
    server: ServerParameter,
  }),
  async execute(_toolCallId, params, signal, _onUpdate, ctx) {
    const { servers, timeoutMs } = loadRuntime(ctx.cwd, { projectTrusted: ctx.isProjectTrusted() });
    const { root, routes, skipped } = selectDiagnosticRoutes(
      ctx.cwd,
      servers,
      params,
      DEFAULT_FILE_LIMIT,
    );
    const results = [];
    for (const route of routes) {
      signal?.throwIfAborted();
      const result = await runDiagnostics(
        route.server,
        { root, paths: params.paths, limit: params.limit, files: route.files },
        timeoutMs,
        signal,
        ctx,
        STATUS_KEY,
        container,
      );
      signal?.throwIfAborted();
      results.push({ route, result });
    }

    const sections = results.map(
      ({ route, result }) => `${route.reason}\n\n${textFromResult(result)}`,
    );
    if (skipped.length) {
      sections.push(
        `Skipped unavailable default LSP server(s): ${skipped.map((route) => route.server.name).join(", ")}.`,
      );
    }
    return textResult(sections.join("\n\n---\n\n"), {
      root,
      skipped: skipped.map((route) => ({
        server: route.server.name,
        reason: route.reason,
        files: route.files,
      })),
      routes: results.map(({ route, result }) => ({
        server: route.server.name,
        reason: route.reason,
        files: route.files,
        details: result.details,
      })),
    });
  },
});

const lspFixTool = defineTool({
  name: "lsp_fix",
  label: "LSP: Fix",
  description: "Apply source fixes or import organization using configured LSP server routes.",
  promptSnippet: "Apply configured LSP source fixes to a file",
  parameters: Type.Object({
    path: Type.String({
      description: "File to process. The server is selected from configured file extensions.",
    }),
    root: Type.Optional(
      Type.String({ description: "Workspace root for language servers. Defaults to cwd." }),
    ),
    kind: Type.Optional(
      Type.String({ description: "Source action kind. Defaults to source.fixAll." }),
    ),
    write: Type.Optional(
      Type.Boolean({ description: "Write changed text back to the file. Defaults to false." }),
    ),
    server: Type.Optional(
      Type.String({
        description: "Optional configured LSP server name. Defaults to extension-based inference.",
      }),
    ),
  }),
  async execute(_toolCallId, params, signal, _onUpdate, ctx) {
    const { servers, timeoutMs } = loadRuntime(ctx.cwd, { projectTrusted: ctx.isProjectTrusted() });
    const { root, route } = selectFixRoute(ctx.cwd, servers, params);
    return runFix(
      route.server,
      { root, path: params.path, kind: params.kind, write: params.write },
      timeoutMs,
      signal,
      ctx,
      STATUS_KEY,
      container,
    );
  },
});

// Where LSP servers run: pi-container announces its sandbox on
// "container:sandbox"; without it, servers spawn directly on the host.
// Never reset this in session_start/session_shutdown — load order and the
// re-announce on container recreation keep it current (same contract
// pi-permission-auto-review relies on).
let container: ContainerTarget | undefined;

export default function lsp(pi: ExtensionAPI): void {
  pi.events.on(CONTAINER_SANDBOX_EVENT, (data) => {
    const event = data as ContainerSandboxEvent | undefined;
    // Servers spawn through the runtime CLI's `exec -i`; pi-container's smolvm
    // sandbox is driven by an in-process SDK with no CLI spawn path, so its
    // events fall back to host spawning until an interactive exec exists.
    container =
      event?.active && event.name && event.runtime && event.runtime !== "smolvm"
        ? { runtime: event.runtime, name: event.name }
        : undefined;
  });

  const sessions = new WeakMap<object, SessionScope>();
  const scopeFor = (ctx: ExtensionContext) => {
    let scope = sessions.get(ctx.sessionManager);
    if (!scope) {
      scope = createSessionScope();
      sessions.set(ctx.sessionManager, scope);
    }
    return scope;
  };

  pi.registerTool({
    ...lspDiagnosticsTool,
    execute(id, params, signal, onUpdate, ctx) {
      return scopeFor(ctx).run(signal, (ownedSignal) =>
        lspDiagnosticsTool.execute(id, params, ownedSignal, onUpdate, ctx),
      );
    },
  });
  pi.registerTool({
    ...lspFixTool,
    execute(id, params, signal, onUpdate, ctx) {
      return scopeFor(ctx).run(signal, (ownedSignal) =>
        lspFixTool.execute(id, params, ownedSignal, onUpdate, ctx),
      );
    },
  });

  pi.registerCommand("lsp", {
    description: "Show LSP server configuration and command availability",
    handler: async (_args, ctx) => {
      try {
        const { servers } = loadRuntime(ctx.cwd, { projectTrusted: ctx.isProjectTrusted() });
        ctx.ui.notify(
          buildStatusMessage(servers, ctx.cwd, container),
          statusLevel(servers, ctx.cwd, container),
        );
      } catch (error) {
        ctx.ui.notify(`LSP config ignored: ${formatError(error)}`, "warning");
      }
    },
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    const drained = scopeFor(ctx).close();
    clearStatus(ctx, STATUS_KEY);
    await drained;
  });
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function textFromResult(result: { content?: Array<{ type?: string; text?: string }> }) {
  return result.content?.find((item) => item.type === "text")?.text ?? "";
}

function buildStatusMessage(
  servers: Server[],
  cwd: string,
  container: ContainerTarget | undefined,
) {
  return servers
    .map((server) => {
      const command = server.command;
      const suffix = container
        ? `container ${container.name}`
        : commandExists(command[0], cwd, commandPathValue(server.env))
          ? "ready"
          : `command missing. ${commandHint(server.name)}`;
      return `${server.name}: ${command.join(" ")} — ${suffix}`;
    })
    .join("\n");
}

function statusLevel(servers: Server[], cwd: string, container: ContainerTarget | undefined) {
  if (container) return "info";
  return servers.every((server) =>
    commandExists(server.command[0], cwd, commandPathValue(server.env)),
  )
    ? "info"
    : "warning";
}
