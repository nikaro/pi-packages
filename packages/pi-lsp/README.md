# pi-lsp

Targeted Language Server Protocol diagnostics and source fixes as Pi tools.
Language servers are configured by command and file extension — either through
the built-in catalog or an `lsp.json` file — and run only while a tool call
needs them: each call spawns the matching server, opens the requested files,
collects diagnostics or source fixes, and shuts the server down.

## Tools

### `lsp_diagnostics`

Run diagnostics through configured servers. All servers matching a file's
extension run, so complementary servers (e.g. `ty` and `ruff` on Python) can
report together. Parameters:

- `paths?`: files or directories to check; defaults to the workspace root.
- `root?`: workspace root for the language servers; defaults to the session cwd.
- `limit?`: maximum files to open per server; defaults to 50.
- `server?`: configured server name, or an array of names.

Diagnostics skip default servers whose command is missing from `PATH` and report
them; an explicitly selected or custom-configured missing command is an error.

### `lsp_fix`

Apply a source action (default `source.fixAll`) through the server matching a
file's extension. When several servers match, pass `server` explicitly.
Parameters:

- `path`: file to fix.
- `root?`: workspace root; defaults to the session cwd.
- `kind?`: source action kind, e.g. `source.organizeImports`.
- `write?`: write the fixed text back to the file; defaults to a preview.
- `server?`: configured server name.

### `/lsp`

Show the configured servers, their commands and whether each command is
available on `PATH`.

## Container

When [pi-container](../pi-container) is active, its `container:sandbox` event
tells pi-lsp to spawn the language servers inside the sandbox
(`<runtime> exec -i -w <workspace> <container> …`) instead of on the host — so
servers resolve the container's own `node_modules`, virtualenvs and toolchains,
while config loading, file discovery and fix writes stay on the host against the
shared bind mount. The servers must exist in the container image —
pi-container's default image ships the catalog servers for TypeScript, Python,
Go, OpenTofu, Markdown and YAML. `/lsp` reports container mode, and configured
`env` values are passed into the container's server process.

This needs a runtime CLI with an interactive `exec -i`; pi-container's smolvm
sandbox is driven by an in-process SDK with no such spawn path, so servers run
on the host while it is the active runtime (the workspace is mounted at the same
path, so discovery and diagnostics still work).

## Configure

Servers resolve from the first of:

1. `<workspace>/.pi/lsp.json`, when Pi trusts the project
2. `~/.pi/agent/lsp.json`
3. the built-in catalog

A custom configuration replaces the entire catalog. The file maps server names
to configs, or uses a wrapper with a global request `timeout` (ms):

```json
{
  "timeout": 30000,
  "ruff": {
    "command": ["uv", "run", "--no-sync", "ruff", "server"],
    "extensions": [".py", ".pyi"]
  }
}
```

Each server supports:

- `command`: argv array used to start the server.
- `extensions`: file extensions that route to this server.
- `env`: environment overrides for the server process; an `env.PATH` value is
  also used to resolve `command[0]`.
- `initialization`: LSP initialization options and workspace configuration
  values.
- `skipDirectories`: extra directory names excluded from discovery.
- `diagnosticsSettleMs` (default 800): quiet period after the latest
  push-diagnostics publication before using the result.
- `pushDiagnosticsGraceMs`: wait for the first publication from a push-only
  server before giving up on a clean document.
- `pullDiagnosticsGraceMs`: wait for a newer push publication after an empty
  pull result.

## Built-in catalog

| Language                | Server          | Command                        | Extensions                                   |
| ----------------------- | --------------- | ------------------------------ | -------------------------------------------- |
| JavaScript / TypeScript | `typescript`    | `tsc --lsp --stdio`            | `.js`, `.jsx`, `.ts`, `.tsx`, `.mts`, `.cts` |
| Python typing           | `ty`            | `ty server`                    | `.py`, `.pyi`                                |
| Python linting          | `ruff`          | `ruff server`                  | `.py`, `.pyi`                                |
| Go                      | `gopls`         | `gopls`                        | `.go`                                        |
| Go linting              | `golangci-lint` | `golangci-lint-langserver`     | `.go`                                        |
| Rust                    | `rust-analyzer` | `rust-analyzer`                | `.rs`                                        |
| OpenTofu                | `tofu-ls`       | `tofu-ls serve`                | `.tf`, `.tofu`, `.tfvars`                    |
| Markdown                | `rumdl`         | `rumdl server`                 | `.md`                                        |
| YAML                    | `yaml`          | `yaml-language-server --stdio` | `.yaml`, `.yml`                              |

Install the servers you need and put them on `PATH`; the extension never
downloads them and starts a server only for a matching tool call. For example,
TypeScript 7's native server ships with the `typescript` package
(`npm i -g typescript`), and OpenTofu's is available as `brew install tofu-ls`.

## License

MIT — see [LICENSE](LICENSE). Based on
[narumiruna's pi-lsp](https://github.com/narumiruna/pi-extensions/tree/main/packages/pi-lsp),
trimmed for this monorepo: no build step, POSIX-only process handling, no legacy
config migration, and a smaller server catalog.
