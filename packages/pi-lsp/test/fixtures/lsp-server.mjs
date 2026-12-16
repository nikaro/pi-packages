// fallow-ignore-file unused-file
// Fake stdio language server for tests: `node lsp-server.mjs <scenario>`.
// Speaks JSON-RPC framing and plays out one canned scenario per invocation.
import process from "node:process";

const scenario = process.argv[2];
let buffer = Buffer.alloc(0);
const openedUris = [];
let configurationRequestId;
// Scenario "pull-confirm": set once the pulled diagnostics were published,
// emulating servers (gopls) that store diagnostics server-side on publication
// and only offer matching quickfixes from then on.
let stored = false;

function send(message) {
  const body = JSON.stringify(message);
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}

function diagnostic(message, line = 0) {
  return {
    range: {
      start: { line, character: 0 },
      end: { line, character: 1 },
    },
    severity: 1,
    source: "fixture",
    message,
  };
}

function publish(uri, diagnostics) {
  send({
    jsonrpc: "2.0",
    method: "textDocument/publishDiagnostics",
    params: { uri, diagnostics },
  });
}

// Re-encode a file URI the way editors and some servers do, addressing the same
// file as the URI the client sent. Percent-encode the first letter of the file
// name so the result always differs from the input.
function alternateEncoding(uri) {
  const lastSeparator = uri.lastIndexOf("/");
  const fileName = uri
    .slice(lastSeparator + 1)
    .replace(/[A-Za-z]/, (letter) => `%${letter.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${uri.slice(0, lastSeparator + 1)}${fileName}`;
}

function capabilities() {
  switch (scenario) {
    case "pull":
    case "pull-empty-then-push":
    case "pull-confirm":
    case "hang-diagnostic":
      return { diagnosticProvider: {}, codeActionProvider: { resolveProvider: true } };
    case "code-action":
    case "overlapping-edits":
      return { codeActionProvider: { resolveProvider: true } };
    case "code-action-literal":
      return { codeActionProvider: true };
    default:
      return {};
  }
}

function handle(message) {
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { capabilities: capabilities() } });
    if (scenario === "configuration") {
      setTimeout(() => {
        configurationRequestId = 1000;
        send({
          jsonrpc: "2.0",
          id: configurationRequestId,
          method: "workspace/configuration",
          params: { items: [{ section: "ruff" }, {}] },
        });
      }, 20);
    }
    return;
  }

  if (!message.method) {
    if (configurationRequestId !== undefined && message.id === configurationRequestId) {
      publish(openedUris[0] ?? "file:///untitled.py", [
        diagnostic(`configuration:${JSON.stringify(message.result)}`),
      ]);
    }
    return;
  }

  if (message.method === "textDocument/didOpen") {
    const uri = message.params.textDocument.uri;
    openedUris.push(uri);
    if (scenario === "push") {
      setTimeout(() => publish(uri, [diagnostic("push diagnostic")]), 30);
    } else if (scenario === "push-sequence") {
      setTimeout(() => publish(uri, [diagnostic("first")]), 20);
      setTimeout(() => publish(uri, [diagnostic("first"), diagnostic("second", 1)]), 40);
    } else if (scenario === "alternate-uri-encoding") {
      setTimeout(
        () => publish(alternateEncoding(uri), [diagnostic("alternate uri encoding diagnostic")]),
        30,
      );
    } else if (scenario === "pull-empty-then-push") {
      setTimeout(() => publish(uri, [diagnostic("late pull diagnostic")]), 40);
    } else if (scenario === "crash-on-open") {
      process.exit(1);
    }
    return;
  }

  if (message.method === "textDocument/diagnostic") {
    if (scenario === "hang-diagnostic") return;
    const items = scenario === "pull-empty-then-push" ? [] : [diagnostic("pull diagnostic")];
    send({ jsonrpc: "2.0", id: message.id, result: { kind: "full", items } });
    if (scenario === "pull-confirm") {
      const uri = message.params.textDocument.uri;
      setTimeout(() => {
        stored = true;
        publish(uri, items);
      }, 50);
    }
    return;
  }

  if (message.method === "textDocument/codeAction") {
    const uri = message.params.textDocument.uri;
    if (scenario === "pull-confirm") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: stored
          ? [
              {
                title: "stored fixture fix",
                kind: "quickfix",
                edit: {
                  changes: {
                    [uri]: [
                      {
                        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                        newText: "// fixed\n",
                      },
                    ],
                  },
                },
              },
            ]
          : [],
      });
    } else if (scenario === "overlapping-edits") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: [{ title: "overlapping fixture fix", kind: "source.fixAll", data: { uri } }],
      });
    } else if (scenario === "code-action") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: [{ title: "fixture fix", kind: "source.fixAll", data: { uri } }],
      });
    } else if (scenario === "code-action-literal") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: [
          {
            title: "literal fixture fix",
            kind: "source.fixAll",
            edit: {
              changes: {
                [uri]: [
                  {
                    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                    newText: "// fixed\n",
                  },
                ],
              },
            },
          },
        ],
      });
    } else {
      send({ jsonrpc: "2.0", id: message.id, result: [] });
    }
    return;
  }

  if (message.method === "codeAction/resolve") {
    if (scenario === "overlapping-edits") {
      const uri = message.params.data.uri;
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          ...message.params,
          edit: {
            changes: {
              [uri]: [
                {
                  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
                  newText: "A",
                },
                {
                  range: { start: { line: 0, character: 2 }, end: { line: 0, character: 7 } },
                  newText: "B",
                },
              ],
            },
          },
        },
      });
    } else if (scenario === "code-action") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          ...message.params,
          edit: {
            changes: {
              [message.params.data.uri]: [
                {
                  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                  newText: "// fixed\n",
                },
              ],
            },
          },
        },
      });
    } else {
      send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32603, message: "unexpected code-action resolve" },
      });
    }
    return;
  }

  if (message.method === "shutdown") {
    send({ jsonrpc: "2.0", id: message.id, result: null });
    return;
  }

  if (message.method === "exit" && scenario !== "hang-shutdown") {
    process.exit(0);
  }
}

process.on("SIGTERM", () => {
  // Survive SIGTERM far longer than any test waits, so only SIGKILL can end
  // the process once the client escalates.
  if (scenario === "hang-shutdown") setTimeout(() => process.exit(0), 10_000);
  else process.exit(0);
});

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const separator = buffer.indexOf("\r\n\r\n");
    if (separator < 0) return;
    const header = buffer.subarray(0, separator).toString("utf8");
    const length = /Content-Length:\s*(\d+)/i.exec(header)?.[1];
    if (!length) return;
    const bodyStart = separator + 4;
    if (buffer.length < bodyStart + Number(length)) return;
    const rawBody = buffer.subarray(bodyStart, bodyStart + Number(length)).toString("utf8");
    buffer = buffer.subarray(bodyStart + Number(length));
    handle(JSON.parse(rawBody));
  }
});
