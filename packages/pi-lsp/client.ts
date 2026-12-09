import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { Server } from "./config.ts";
import { commandPathValue, mergeEnvironment, resolveCommandPath } from "./command.ts";
import { directoryUri } from "./files.ts";
import { positionAt } from "./text-edits.ts";
import type { CodeAction, ContainerTarget, JsonRpcMessage, LspDiagnostic } from "./types.ts";

// Quiet period (ms) after each publish before treating push diagnostics as settled.
const PUBLISHED_DIAGNOSTICS_SETTLE_MS = 800;
// Gopls-style servers store diagnostics server-side only when the push path
// publishes them, and analyzer quickfixes are matched against that stored
// state, not against what a pull returned. The store can trail the pull by
// seconds (gopls's diagnosticsDelay defaults to 1s), so after a non-empty
// pull, wait this long for a publication carrying the same diagnostics.
const PUBLISHED_DIAGNOSTICS_CONFIRM_MS = 3_000;
const PROCESS_EXIT_GRACE_MS = 500;

// Key diagnostics by a canonical path: a server may answer using a different but
// equivalent encoding of the URI the client sent. Several servers, like VS Code,
// send `file:///c%3A/dir/a.md` where pathToFileURL produces `file:///C:/dir/a.md`.
// normalize() also collapses the doubled separators a URI may carry.
// Non-file URIs such as untitled: and jdt: keep their original text.
function documentKey(uri: string) {
  try {
    return path.normalize(fileURLToPath(uri));
  } catch {
    return uri;
  }
}

// Canonical comparable form of a diagnostics set: a server may publish and
// pull the same analysis in any order.
function diagnosticSignature(diagnostics: LspDiagnostic[]) {
  return JSON.stringify(
    diagnostics
      .map((diagnostic) =>
        JSON.stringify([
          diagnostic.range?.start?.line ?? 0,
          diagnostic.range?.start?.character ?? 0,
          diagnostic.range?.end?.line ?? 0,
          diagnostic.range?.end?.character ?? 0,
          diagnostic.source ?? "",
          diagnostic.message,
        ]),
      )
      .sort(),
  );
}

export class LspClient {
  // #child is the live connection, cleared when the server is deemed dead;
  // #process stays set so shutdown() can still await and SIGKILL a lingering
  // process that survived an earlier failure or SIGTERM.
  #child?: ChildProcessWithoutNullStreams;
  #process?: ChildProcessWithoutNullStreams;
  #processExit?: Promise<void>;
  #buffer = Buffer.alloc(0);
  #nextId = 1;
  #pending = new Map<
    number,
    {
      resolve: (message: JsonRpcMessage) => void;
      reject: (reason: unknown) => void;
      timeout: NodeJS.Timeout;
    }
  >();
  #publishedDiagnostics = new Map<string, { version: number; diagnostics: LspDiagnostic[] }>();
  #diagnosticWaiters = new Map<
    string,
    Set<{
      onPublish: (publication: { version: number; diagnostics: LspDiagnostic[] }) => void;
      reject: (reason: unknown) => void;
      dispose: () => void;
    }>
  >();
  #stderr = "";
  #serverCapabilities: Record<string, unknown> = {};
  #server: Server;
  #cwd: string;
  #timeoutMs: number;
  #container?: ContainerTarget;

  constructor(server: Server, cwd: string, timeoutMs: number, container?: ContainerTarget) {
    this.#server = server;
    this.#cwd = cwd;
    this.#timeoutMs = timeoutMs;
    this.#container = container;
  }

  async start() {
    const [command, ...args] = this.#server.command;
    let spawnCommand: string;
    let spawnArgs: string[];
    if (this.#container) {
      // The workspace is bind-mounted at the same absolute path in the
      // sandbox, so URIs, paths and the -w workdir agree; the server
      // resolves its own PATH inside the container. Apple container exec
      // and docker exec share the -i/-e/-w flag surface.
      spawnCommand = this.#container.runtime;
      spawnArgs = [
        "exec",
        "-i",
        ...execEnvironment(this.#server.env),
        "-w",
        this.#cwd,
        this.#container.name,
        ...this.#server.command,
      ];
    } else {
      const commandPath = resolveCommandPath(
        command,
        this.#cwd,
        commandPathValue(this.#server.env),
      );
      if (!commandPath) {
        throw new Error(
          `${this.#server.name} LSP command not found: ${command}. ${commandHint(this.#server.name)}`,
        );
      }
      spawnCommand = commandPath;
      spawnArgs = args;
    }

    const child = spawn(spawnCommand, spawnArgs, {
      cwd: this.#cwd,
      env: mergeEnvironment(this.#server.env),
      stdio: "pipe",
    });
    this.#child = child;
    this.#process = child;
    this.#processExit = new Promise((resolve) => {
      const finish = () => {
        child.off("exit", finish);
        child.off("close", finish);
        resolve();
      };
      child.once("exit", finish);
      child.once("close", finish);
    });
    child.stdout.on("data", (chunk) => {
      try {
        this.#onData(chunk);
      } catch (error) {
        this.#fail(
          `${this.#server.name} LSP server sent invalid JSON-RPC data: ${formatErrorMessage(error)}.${this.#formatStderr()}`,
        );
      }
    });
    child.stderr.on("data", (chunk) => {
      this.#stderr += chunk.toString();
    });
    child.stdin.on("error", (error) => {
      this.#fail(
        `${this.#server.name} LSP stdin write failed: ${formatErrorMessage(error)}.${this.#formatStderr()}`,
      );
    });
    child.once("exit", (code, signal) => {
      if (this.#child === child) this.#child = undefined;
      if (this.#process === child) this.#process = undefined;
      const reason = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`;
      this.#rejectPending(
        (id) =>
          `${this.#server.name} LSP server exited before response ${id} (${reason}).${this.#formatStderr()}`,
      );
    });

    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", (error) => {
        const message = `${this.#server.name} LSP process failed to start: ${error.message}.${this.#formatStderr()}`;
        this.#rejectPending(message);
        if (this.#child === child) this.#child = undefined;
        if (this.#process === child) this.#process = undefined;
        reject(new Error(message));
      });
    });
  }

  async initialize(root: string) {
    const rootUri = directoryUri(root);
    const workspaceFolders = [{ uri: rootUri, name: path.basename(root) || "workspace" }];
    const response = await this.request("initialize", {
      processId: process.pid,
      rootUri,
      workspaceFolders,
      initializationOptions: this.#server.initialization ?? {},
      capabilities: {
        textDocument: {
          // This spawn-per-call client can't track dynamic registrations, so
          // capabilities must be advertised statically.
          codeAction: {
            dynamicRegistration: false,
            // Some servers only advertise resolveProvider when the client
            // supports literal CodeAction objects as well as resolve.
            codeActionLiteralSupport: {
              codeActionKind: {
                valueSet: [
                  "",
                  "quickfix",
                  "refactor",
                  "refactor.extract",
                  "refactor.inline",
                  "refactor.rewrite",
                  "source",
                  "source.organizeImports",
                  "source.fixAll",
                ],
              },
            },
            resolveSupport: { properties: ["edit"] },
          },
          diagnostic: { dynamicRegistration: false, relatedDocumentSupport: true },
          publishDiagnostics: {},
          synchronization: { didSave: true },
        },
        workspace: {
          configuration: true,
          workspaceEdit: { documentChanges: true },
          workspaceFolders: true,
        },
      },
    });
    this.#serverCapabilities =
      (response.result as { capabilities?: Record<string, unknown> } | undefined)?.capabilities ??
      {};
    this.notify("initialized", {});
    if (this.#server.initialization) {
      this.notify("workspace/didChangeConfiguration", { settings: this.#server.initialization });
    }
  }

  didOpen(uri: string, text: string, languageId: string) {
    this.notify("textDocument/didOpen", {
      textDocument: { uri, languageId, version: 1, text },
    });
  }

  didClose(uri: string) {
    if (!this.#child) return;
    this.notify("textDocument/didClose", {
      textDocument: { uri },
    });
  }

  async diagnostics(uri: string) {
    // Only pull if the server advertised it; otherwise use push diagnostics.
    if (!this.#serverCapabilities.diagnosticProvider) {
      return this.#waitForPublishedDiagnostics(
        uri,
        this.#server.pushDiagnosticsGraceMs
          ? {
              afterVersion: 0,
              diagnostics: [],
              waitMs: this.#server.pushDiagnosticsGraceMs,
            }
          : undefined,
      );
    }
    const published = this.#publishedDiagnostics.get(documentKey(uri));
    // Ignore a provisional empty publish, but preserve diagnostics that arrived before the pull.
    const afterVersion = published?.diagnostics.length
      ? published.version - 1
      : (published?.version ?? 0);
    const response = await this.request("textDocument/diagnostic", {
      textDocument: { uri },
    });
    const result = response.result as { items?: LspDiagnostic[] } | undefined;
    const diagnostics = result?.items ?? [];
    if (diagnostics.length > 0 || !this.#server.pullDiagnosticsGraceMs) return diagnostics;
    return this.#waitForPublishedDiagnostics(uri, {
      afterVersion,
      diagnostics,
      waitMs: this.#server.pullDiagnosticsGraceMs,
    });
  }

  /**
   * Waits until the server has published diagnostics matching `diagnostics`,
   * so a following codeAction request can match them against the server's
   * stored state (see PUBLISHED_DIAGNOSTICS_CONFIRM_MS). Resolves immediately
   * for an empty set, when a matching publication already arrived, or when
   * the grace expires.
   */
  async confirmDiagnostics(uri: string, diagnostics: LspDiagnostic[]) {
    if (diagnostics.length === 0) return;
    const key = documentKey(uri);
    const signature = diagnosticSignature(diagnostics);
    const published = this.#publishedDiagnostics.get(key);
    if (published && diagnosticSignature(published.diagnostics) === signature) return;

    await new Promise<void>((resolve) => {
      let timeout: NodeJS.Timeout | undefined;
      function finish() {
        if (timeout) clearTimeout(timeout);
        waiter.dispose();
        resolve();
      }
      const waiter = {
        onPublish: (publication: { diagnostics: LspDiagnostic[] }) => {
          if (diagnosticSignature(publication.diagnostics) === signature) finish();
        },
        // Connection failure: let the codeAction request surface the error.
        reject: () => finish(),
        dispose: () => {
          const set = this.#diagnosticWaiters.get(key);
          set?.delete(waiter);
          if (set && set.size === 0) this.#diagnosticWaiters.delete(key);
        },
      };
      timeout = setTimeout(finish, Math.min(PUBLISHED_DIAGNOSTICS_CONFIRM_MS, this.#timeoutMs));
      const set = this.#diagnosticWaiters.get(key) ?? new Set<typeof waiter>();
      set.add(waiter);
      this.#diagnosticWaiters.set(key, set);
    });
  }

  async codeActions(uri: string, text: string, diagnostics: LspDiagnostic[], kind: string) {
    const response = await this.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: { line: 0, character: 0 }, end: positionAt(text, text.length) },
      context: { diagnostics, only: [kind] },
    });
    return (response.result as CodeAction[] | null | undefined) ?? [];
  }

  async resolveActions(actions: CodeAction[]) {
    // Only resolve when the server advertised resolveProvider; otherwise use the
    // action as-is. Any error from an advertised resolve is real and propagates.
    const codeActionProvider = this.#serverCapabilities.codeActionProvider;
    const canResolve =
      typeof codeActionProvider === "object" &&
      codeActionProvider !== null &&
      (codeActionProvider as { resolveProvider?: boolean }).resolveProvider === true;

    const resolvedActions: CodeAction[] = [];
    for (const action of actions) {
      if (action.edit || !canResolve) {
        resolvedActions.push(action);
        continue;
      }

      const response = await this.request("codeAction/resolve", action);
      resolvedActions.push((response.result as CodeAction | undefined) ?? action);
    }

    return resolvedActions;
  }

  async shutdown() {
    const child = this.#process;
    const processExit = this.#processExit;
    if (!child || !processExit) return;

    if (this.#child === child) {
      try {
        await this.request("shutdown", null);
        this.notify("exit", undefined);
        if (await settlesWithin(processExit, PROCESS_EXIT_GRACE_MS)) return;
      } catch {
        // The process may already be gone; terminate it below if needed.
      }
    }

    this.close();
    if (await settlesWithin(processExit, PROCESS_EXIT_GRACE_MS)) return;
    child.kill("SIGKILL");
    await processExit;
  }

  close() {
    this.#rejectPending(`${this.#server.name} LSP request cancelled.`);

    if (this.#child && !this.#child.killed) this.#child.kill("SIGTERM");
    this.#child = undefined;
  }

  #rejectPending(message: string | ((id: number | "diagnostics") => string)) {
    for (const [id, pending] of this.#pending.entries()) {
      clearTimeout(pending.timeout);
      pending.reject(new Error(typeof message === "string" ? message : message(id)));
    }
    this.#pending.clear();
    for (const waiters of this.#diagnosticWaiters.values()) {
      // Each waiter only deletes itself during iteration; JS Sets tolerate that.
      for (const waiter of waiters) {
        waiter.reject(new Error(typeof message === "string" ? message : message("diagnostics")));
      }
    }
    this.#diagnosticWaiters.clear();
  }

  #fail(message: string) {
    this.#rejectPending(message);
    if (this.#child && !this.#child.killed) this.#child.kill("SIGTERM");
    this.#child = undefined;
  }

  private request(method: string, params: unknown) {
    const id = this.#nextId++;

    return new Promise<JsonRpcMessage>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#pending.delete(id);
        reject(
          new Error(
            `${this.#server.name} LSP request timed out: ${method}.${this.#formatStderr()}`,
          ),
        );
      }, this.#timeoutMs);
      this.#pending.set(id, { resolve, reject, timeout });

      try {
        this.#send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        clearTimeout(timeout);
        this.#pending.delete(id);
        reject(error);
      }
    });
  }

  private notify(method: string, params: unknown) {
    this.#send(
      params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params },
    );
  }

  #send(message: JsonRpcMessage) {
    if (!this.#child) throw new Error(`${this.#server.name} LSP server is not running.`);

    const body = JSON.stringify(message);
    try {
      this.#child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    } catch (error) {
      const errorMessage = `${this.#server.name} LSP stdin write failed: ${formatErrorMessage(error)}.${this.#formatStderr()}`;
      this.#fail(errorMessage);
      throw new Error(errorMessage);
    }
  }

  #onData(chunk: Buffer) {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);

    while (true) {
      const separator = this.#buffer.indexOf("\r\n\r\n");
      if (separator < 0) return;

      const header = this.#buffer.subarray(0, separator).toString("utf8");
      const contentLength = /Content-Length:\s*(\d+)/i.exec(header)?.[1];
      if (!contentLength) throw new Error(`Invalid LSP response header: ${header}`);

      const bodyStart = separator + 4;
      const bodyLength = Number(contentLength);
      if (this.#buffer.length < bodyStart + bodyLength) return;

      const rawBody = this.#buffer.subarray(bodyStart, bodyStart + bodyLength).toString("utf8");
      this.#buffer = this.#buffer.subarray(bodyStart + bodyLength);
      this.#handleMessage(JSON.parse(rawBody) as JsonRpcMessage);
    }
  }

  #handleMessage(message: JsonRpcMessage) {
    if (Object.hasOwn(message, "id") && !message.method) {
      const pending = typeof message.id === "number" ? this.#pending.get(message.id) : undefined;
      if (!pending) return;

      clearTimeout(pending.timeout);
      this.#pending.delete(message.id as number);
      if (message.error) {
        pending.reject(new Error(`${this.#server.name} LSP error: ${message.error.message}`));
      } else {
        pending.resolve(message);
      }
      return;
    }

    if (message.method === "textDocument/publishDiagnostics") {
      const params = message.params as { uri?: string; diagnostics?: LspDiagnostic[] } | undefined;
      if (params?.uri) {
        const key = documentKey(params.uri);
        const previousVersion = this.#publishedDiagnostics.get(key)?.version ?? 0;
        const publication = {
          version: previousVersion + 1,
          diagnostics: params.diagnostics ?? [],
        };
        this.#publishedDiagnostics.set(key, publication);
        const waiters = this.#diagnosticWaiters.get(key);
        if (waiters) {
          for (const waiter of waiters) waiter.onPublish(publication);
        }
      }
      return;
    }

    if (Object.hasOwn(message, "id") && message.method) {
      this.#respondToServerRequest(message);
    }
  }

  #waitForPublishedDiagnostics(
    uri: string,
    fallback?: { afterVersion: number; diagnostics: LspDiagnostic[]; waitMs: number },
  ) {
    // See PUBLISHED_DIAGNOSTICS_SETTLE_MS. Bounded by #timeoutMs.
    const key = documentKey(uri);
    return new Promise<LspDiagnostic[]>((resolve, reject) => {
      let settleTimer: NodeJS.Timeout | undefined;
      let fallbackTimer: NodeJS.Timeout | undefined;
      let overallTimer: NodeJS.Timeout | undefined;
      let sawNonEmptyPublication = false;
      const afterVersion = fallback?.afterVersion ?? 0;

      const dispose = () => {
        if (settleTimer) clearTimeout(settleTimer);
        if (fallbackTimer) clearTimeout(fallbackTimer);
        if (overallTimer) clearTimeout(overallTimer);
        const set = this.#diagnosticWaiters.get(key);
        set?.delete(waiter);
        if (set && set.size === 0) this.#diagnosticWaiters.delete(key);
      };
      const settleWith = (diagnostics: LspDiagnostic[]) => {
        dispose();
        resolve(diagnostics);
      };
      const fail = (reason: unknown) => {
        dispose();
        reject(reason);
      };
      const onPublish = (publication: { version: number; diagnostics: LspDiagnostic[] }) => {
        if (publication.version <= afterVersion) return;
        if (fallback && publication.diagnostics.length === 0 && !sawNonEmptyPublication) return;
        sawNonEmptyPublication ||= publication.diagnostics.length > 0;
        if (fallbackTimer) clearTimeout(fallbackTimer);
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(
          () => settleWith(this.#publishedDiagnostics.get(key)?.diagnostics ?? []),
          this.#server.diagnosticsSettleMs ?? PUBLISHED_DIAGNOSTICS_SETTLE_MS,
        );
      };

      const waiter = { onPublish, reject: fail, dispose };
      const set = this.#diagnosticWaiters.get(key) ?? new Set<typeof waiter>();
      set.add(waiter);
      this.#diagnosticWaiters.set(key, set);

      if (fallback) {
        fallbackTimer = setTimeout(
          () => {
            const latest = this.#publishedDiagnostics.get(key);
            settleWith(
              latest && latest.version > afterVersion ? latest.diagnostics : fallback.diagnostics,
            );
          },
          Math.min(fallback.waitMs, this.#timeoutMs),
        );
      }
      overallTimer = setTimeout(() => {
        const latest = this.#publishedDiagnostics.get(key);
        if (latest && latest.version > afterVersion) {
          settleWith(latest.diagnostics);
        } else if (fallback) {
          settleWith(fallback.diagnostics);
        } else {
          fail(
            new Error(
              `${this.#server.name} LSP did not return diagnostics for ${uri} before timeout.`,
            ),
          );
        }
      }, this.#timeoutMs);

      const existing = this.#publishedDiagnostics.get(key);
      if (existing) onPublish(existing);
    });
  }

  #respondToServerRequest(message: JsonRpcMessage) {
    if (message.method === "workspace/configuration") {
      const params = message.params as { items?: Array<{ section?: string }> } | undefined;
      this.#send({
        jsonrpc: "2.0",
        id: message.id,
        result: (params?.items ?? []).map((item) => this.#configurationValue(item.section)),
      });
      return;
    }

    if (message.method === "workspace/workspaceFolders") {
      const rootUri = directoryUri(this.#cwd);
      this.#send({
        jsonrpc: "2.0",
        id: message.id,
        result: [{ uri: rootUri, name: path.basename(this.#cwd) || "workspace" }],
      });
      return;
    }

    if (
      message.method === "client/registerCapability" ||
      message.method === "client/unregisterCapability"
    ) {
      this.#send({ jsonrpc: "2.0", id: message.id, result: null });
      return;
    }

    this.#send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32601, message: `Method not found: ${message.method ?? "unknown"}` },
    });
  }

  #configurationValue(section: string | undefined) {
    if (!section) return this.#server.initialization ?? {};
    return this.#server.initialization?.[section] ?? {};
  }

  #formatStderr() {
    const stderr = this.#stderr.trim();
    return stderr ? `\nServer stderr:\n${stderr}` : "";
  }
}

export function commandHint(name: string) {
  return `Install ${name} or update its command in lsp.json.`;
}

function execEnvironment(env: Record<string, string> | undefined) {
  return Object.entries(env ?? {}).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
}

function formatErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function settlesWithin(promise: Promise<void>, timeoutMs: number) {
  return new Promise<boolean>((resolve) => {
    const timeout = setTimeout(() => resolve(false), timeoutMs);
    void promise.then(() => {
      clearTimeout(timeout);
      resolve(true);
    });
  });
}
