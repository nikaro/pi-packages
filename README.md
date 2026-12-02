# pi-packages

[![CI](https://ci.karolak.fr/api/badges/2/status.svg)](https://ci.karolak.fr/repos/2)

Personal [Pi](https://pi.dev) packages monorepo.

## Packages

| Package                                                           | Description                                         |
| ----------------------------------------------------------------- | --------------------------------------------------- |
| [`pi-container`](packages/pi-container)                           | Runs pi's tools inside a container                  |
| [`pi-permission-gate`](packages/pi-permission-gate)               | Checks every tool call against permission rules     |
| [`pi-permission-auto-review`](packages/pi-permission-auto-review) | Lets a model answer permission questions            |
| [`pi-caffeinate`](packages/pi-caffeinate)                         | Keeps the computer awake while the agent is running |
| [`pi-auto-name`](packages/pi-auto-name)                           | Names the session after the first submitted prompt  |
| [`pi-mcp-trees`](packages/pi-mcp-trees)                           | Registers MCP servers per directory tree            |
| [`pi-footer`](packages/pi-footer)                                 | Session info, token ledger and context bar          |
| [`pi-memory`](packages/pi-memory)                                 | Project memory with AGENTS.md promotion             |
| [`pi-web-tools`](packages/pi-web-tools)                           | Web search and fetch with a Firefox fallback        |
| [`pi-lsp`](packages/pi-lsp)                                       | Targeted LSP diagnostics and source fixes           |

The repository root is itself a pi package: one install loads the extensions of
every package under `packages/`.

Only the root package is installed, so the runtime dependencies of `packages/*`
are mirrored in the root `package.json` — dependencies declared in a workspace
alone would never be installed.

Point the `@nka` scope at the Forgejo package registry:

```sh
# ~/.npmrc
@nka:registry=https://git.karolak.fr/api/packages/nicolas/npm/
```

```bash
pi install npm:@nka/pi-packages
```

Or add to `~/.pi/agent/settings.json`:

```json
{
  "packages": [
    "npm:@nka/pi-packages"
  ]
}
```

### Loading individual extensions

A project can load only some extensions by narrowing the entry in
`.pi/settings.json`:

```json
{
  "packages": [
    {
      "source": "npm:@nka/pi-packages",
      "extensions": ["packages/pi-permission-gate/index.ts"]
    }
  ]
}
```

Filters also accept `!path` to exclude an extension and `[]` to load none.
`pi config` toggles extensions one by one, interactively.

## Development

```bash
pnpm install
pnpm check      # TypeScript
pnpm test       # vitest
```

Packages are wired via pnpm workspaces (`packages/*`).
