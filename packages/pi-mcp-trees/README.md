# pi-mcp-trees

Registers MCP servers per directory tree. Pi reads project servers only from
`.pi/mcp.json` in the working directory, so servers shared across many projects
would have to be copied or symlinked into each one. This extension reads one
user-level map of directories to servers instead, and registers the ones whose
directory contains the session directory.

## Configure

`~/.pi/agent/mcp-trees.json` maps directories to `mcpServers`-shaped objects.
`~` expands to the home directory:

```json
{
  "~/projects/work": {
    "mcp1": { "command": "npx", "args": ["-y", "mcp1"] },
    "mcp2": { "url": "https://example.com/mcp2" }
  },
  "~/projects/work/group1": {
    "mcp3": { "url": "https://example.com/mcp3" }
  },
  "~/projects/work/group1/proj1": {
    "mcp5": { "command": "uvx", "args": ["mcp5"] }
  },
  "~/projects/work/group2": {
    "mcp3": { "enabled": false }
  }
}
```

A session in `~/projects/work/group1/proj1` gets mcp1, mcp2, mcp3, and mcp5; a
session in `~/projects/work/group2/x` gets mcp1, mcp2, and no mcp3.

## Rules

- A directory's servers apply to every session run inside it, however deep.
- Definitions from deeper directories win: a deeper entry replaces a shallower
  server of the same name, or — when it has no `command`, `url`, or `type` —
  overrides only `enabled`, `exposure`, and `toolExposure`, like a project
  `mcp.json` entry overrides a user-level one.
- Entries take the same fields as `mcp.json` servers: `exposure`,
  `toolExposure`, `description`, `timeout`, `env` and `cwd` for stdio servers,
  `headers` and `oauth` for HTTP servers.
- Servers defined in any `mcp.json` (user-level or project) take precedence over
  tree servers of the same name, and `/mcp` shows the override. A tree entry
  cannot patch an `mcp.json` server — define the base in `mcp-trees.json` too.
- Registrations are not gated by project trust: the config is user-level, and
  its servers run with the user's permissions in every directory under the
  mapped trees.
- The file is re-read on every session start (`/reload` after editing it); a
  missing file disables all tree servers, and a broken one keeps the current
  registrations and reports the parse error.

## Install

The extension ships with the repository package (see the
[repository README](../../README.md)); load only it with:

```json
{
  "packages": [
    {
      "source": "npm:@nka/pi-packages",
      "extensions": ["packages/pi-mcp-trees/index.ts"]
    }
  ]
}
```
