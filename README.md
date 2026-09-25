# pi-packages

Personal [Pi](https://pi.dev) packages monorepo.

## Packages

| Package                                                           | Description                                         |
| ----------------------------------------------------------------- | --------------------------------------------------- |
| [`pi-sandbox`](packages/pi-sandbox)                               | OS-level sandboxing for bash with hard-block policy |
| [`pi-permission-gate`](packages/pi-permission-gate)               | Minimal permissions gate with authorizer chain      |
| [`pi-permission-auto-review`](packages/pi-permission-auto-review) | Model-backed risk reviewer for permission asks      |
| [`pi-caffeinate`](packages/pi-caffeinate)                         | Keeps the computer awake while the agent is running |

The repository root is a meta-package: a single install loads the extensions of
all packages below `packages/`, plus the [`subagent` skill](skills/subagent)
(parallel headless `pi -p` delegation).

Runtime dependencies of `packages/*` are mirrored in the root `package.json`:
pi's git installer runs `npm install` at the repository root only, so
workspace-level dependencies are invisible to it.

```bash
pi install git:git.karolak.fr/nicolas/pi-packages
```

Or add to `~/.pi/agent/settings.json`:

```json
{
  "packages": [
    "git:git.karolak.fr/nicolas/pi-packages"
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
      "source": "git:git.karolak.fr/nicolas/pi-packages",
      "extensions": ["packages/pi-permission-gate/index.ts"]
    }
  ]
}
```

Filters accept `!path` to exclude and `[]` to load none. `pi config` toggles
individual extensions interactively.

## Development

```bash
pnpm install
pnpm check      # TypeScript
pnpm test       # node --test
```

Packages are wired via pnpm workspaces (`packages/*`).
