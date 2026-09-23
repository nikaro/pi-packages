# pi-packages

Personal [Pi](https://pi.dev) packages monorepo.

## Packages

| Package | Description |
|---------|-------------|
| [`pi-permission-gate`](packages/pi-permission-gate) | Minimal permissions gate with authorizer chain |
| [`pi-permission-auto-review`](packages/pi-permission-auto-review) | Model-backed risk reviewer for permission asks |

## Install

```bash
pi install git:git.karolak.fr/nicolas/pi-packages/packages/pi-permission-gate
pi install git:git.karolak.fr/nicolas/pi-packages/packages/pi-permission-auto-review
```

Or add to `~/.pi/agent/settings.json`:

```json
{
  "packages": [
    "git:git.karolak.fr/nicolas/pi-packages/packages/pi-permission-gate",
    "git:git.karolak.fr/nicolas/pi-packages/packages/pi-permission-auto-review"
  ]
}
```

## Development

```bash
pnpm install
pnpm check      # TypeScript
pnpm test       # node --test
```

Packages are wired via pnpm workspaces (`packages/*`).
