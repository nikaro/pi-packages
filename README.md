# pi-packages

[![CI](https://ci.karolak.fr/api/badges/2/status.svg)](https://ci.karolak.fr/repos/2)

Personal [Pi](https://pi.dev) packages monorepo.

## Packages

| Package                                                           | Description                                         |
| ----------------------------------------------------------------- | --------------------------------------------------- |
| [`pi-gondolin`](packages/pi-gondolin)                             | Runs built-in tools and `!` commands in a micro-VM  |
| [`pi-web-tools`](packages/pi-web-tools)                           | Fetch web pages and search the web as Pi tools      |
| [`pi-permission-gate`](packages/pi-permission-gate)               | Checks every tool call against permission rules     |
| [`pi-permission-auto-review`](packages/pi-permission-auto-review) | Lets a model answer permission questions            |
| [`pi-caffeinate`](packages/pi-caffeinate)                         | Keeps the computer awake while the agent is running |
| [`pi-auto-name`](packages/pi-auto-name)                           | Names the session after the first submitted prompt  |

The repository root is itself a pi package: one install loads the extensions of
every package under `packages/`.

pi's git installer runs `npm install` only at the repository root, so the
runtime dependencies of `packages/*` are mirrored in the root `package.json` —
dependencies declared in a workspace alone would never be installed.

```bash
pi install git:git.karolak.fr/nicolas/pi-packages
```

Or via npm, with the `@nka` scope pointed at the Forgejo package registry:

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
    "git:git.karolak.fr/nicolas/pi-packages"
  ]
}
```

(or `"npm:@nka/pi-packages"` with the registry configured as above).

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

Filters also accept `!path` to exclude an extension and `[]` to load none.
`pi config` toggles extensions one by one, interactively.

## Images

The [`images/`](images) directory hosts our custom Gondolin guest images and the
registry config (`images/registry.json`) that distributes them; see its README
for the build-and-publish workflow.

## Development

```bash
pnpm install
pnpm check      # TypeScript
pnpm test       # vitest
```

Packages are wired via pnpm workspaces (`packages/*`).
