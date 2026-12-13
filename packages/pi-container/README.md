# pi-container

Runs [Pi](https://pi.dev)'s tools inside a container, instead of on the host.

The host working directory is bind-mounted at the same absolute path inside the
container, so file changes write through to the host and the same path spelling
works in every tool. Every model-facing filesystem tool — `bash`, `!` commands,
`read`, `write`, `edit`, `ls`, `find`, and `grep` — executes inside the
container. The pi package itself is mounted read-only at `/pi/package` and the
system prompt's documentation paths are rewritten to it. Loaded skills get the
same treatment: their directories are mounted read-only under
`/pi/skills/<skill-name>` and the prompt's skill locations are rewritten to
those paths, so a skill stays loadable even when its directory on the host is
reached through a symlink (resolved before mounting). Skills that already live
inside the workspace or the pi package reuse those mounts instead. The host temp
directory (`os.tmpdir()`) is mounted read-only at the same path, so pi's
full-output files for truncated tool output — written by the pi process on the
host — remain readable inside the container. The prompt also states the path
scope: built-in tools run in the container, MCP tools and other extensions'
tools run on the host, and project paths are identical in both places. Only
`/pi/package` and `/pi/skills` paths need translation when crossing the
boundary. The container uses its default network with no TLS interception — no
proxy environment variables or certificate authorities are injected.

`ls`, `find`, and `grep` are not part of pi's default tool selection, so they
are registered inactive and only reach the model when the selection enables them
(`--tools`, or the `defaultTools` setting with `"+find"`-style entries). A
running session picks up newly added `defaultTools` entries after `/reload`;
when enabled, the tool names resolve to the container-backed implementations,
which run inside the container like the other tools.

## Requirements

Default runtime — [Apple `container`](https://github.com/apple/container):

- Mac with Apple silicon on macOS 26+
- `container` installed and the system service started
  (`container system start`)

Alternative runtime — Docker:

- A running Docker daemon (Docker Desktop, colima, OrbStack, …)

## Configuration

Configuration lives in JSON files, not `settings.json`. A global
`container.json` in the pi agent directory (`~/.pi/agent/container.json`) is
merged with a project-level `.pi/container.json` — the project file wins on
every key it sets, and is only read when the project is trusted:

```json
{
  "runtime": "container",
  "image": "git.karolak.fr/nicolas/pi-packages:2.12.1",
  "mounts": ["/home/me/.gitconfig:/root/.gitconfig:ro"]
}
```

| Key           | Env var                     | Default                                     |
| ------------- | --------------------------- | ------------------------------------------- |
| `runtime`     | `PI_CONTAINER_RUNTIME`      | `container`                                 |
| `image`       | `PI_CONTAINER_IMAGE`        | `git.karolak.fr/nicolas/pi-packages:2.12.1` |
| `mounts`      | `PI_CONTAINER_MOUNTS`       | —                                           |
| `env`         | `PI_CONTAINER_ENV`          | —                                           |
| `nodeModules` | `PI_CONTAINER_NODE_MODULES` | auto (JS projects)                          |

Env vars win over both files. `runtime` is `container` (Apple container,
default) or `docker`.

`mounts` takes extra bind mounts in runtime `-v` syntax (`host:guest[:opts]`);
the env var carries a comma-separated list.

`env` lists host environment variable names that are forwarded into `bash`
commands (default: none). Only `PI_*` and `AI_AGENT` cross the boundary
automatically; everything else — credentials, agent sockets, host paths — stays
on the host. Listing a name in `container.json` or `PI_CONTAINER_ENV` makes it
available inside the container for that project.

### Node modules

For JS projects (a `package.json` or `node_modules` at the workspace root) the
container shadows `node_modules` with a tmpfs mounted at `<cwd>/node_modules` —
the container-local equivalent of a Kubernetes `emptyDir`: memory-backed and
vanishing when the container stops, so run `pnpm install` inside the container
again after each container restart. A single `node_modules` tree can only hold
one platform's native binaries, so host and container `pnpm install` runs never
share state — each side keeps its own platform's binaries from the same
lockfile. Set `"nodeModules": false` in `container.json` (env
`PI_CONTAINER_NODE_MODULES=off`) to share one install with the host instead
(only safe when both sides run on the same platform); `true`/`on` forces the
shadow in every project.

The default image is built from the package's [Dockerfile](Dockerfile)
(`docker.io/alpine:3.24.4` plus git, bash, node, pnpm, python, uv, go, common
CLI tools, and the language servers backing pi-lsp's catalog — TypeScript,
Python, Go, OpenTofu, Markdown, YAML; rust-analyzer needs a Rust toolchain the
image does not carry); build and push your own if you need a different toolset.

## Sandbox event

The extension emits a `container:sandbox` event when the container boundary
starts (payload `{ active: true, runtime, name, guestWorkspace, mounts }`, with
`name` being the container to exec into and `mounts` listing each host bind
mount as `{ guest, readOnly }`) and `{ active: false }` when it stops, so other
extensions can judge tool calls against where they actually run, or run their
own processes inside the sandbox — pi-permission-auto-review uses it to rate
blast radius, and pi-lsp spawns its language servers in the container.

## Install

Point the `@nka` scope at the Forgejo package registry (see the
[repository README](../../README.md) for the `~/.npmrc` line):

```bash
pi install npm:@nka/pi-packages
```

The repository root installs all extensions in the monorepo; see the
[repository README](../../README.md) for loading a single extension via filters.

## Limitations

- Killing a timed-out or aborted command only kills the local CLI client; the
  command's process may keep running inside the container.
- A symlink inside a skill directory pointing elsewhere on the host is not
  followed; only the skill directory's own path is resolved through symlinks.
- Only `PI_*`, `AI_AGENT` and the names listed in `env` reach commands inside
  the container; `PATH`, `HOME`, `TMPDIR` and every other host variable stay on
  the host.
- `find` and `grep` run the image's own `fd` and `rg` with pi's host-tool
  arguments, so their glob and gitignore semantics match the host tools. Two
  ceilings remain: pi's custom-operations contract filters `node_modules`/`.git`
  after fd's result limit, so a search outside a git repo can under-fill that
  limit, and rg always scans everything (the host run kills rg once the match
  limit is proven exceeded).
- Writes inside the container outside the working directory or `/pi/package` are
  ephemeral and vanish with the container.
- If pi is killed hard, the container leaks; remove leftovers with
  `container rm -f $(container ls -q --filter name=pi-container-)` or the docker
  equivalent.
- With the docker runtime on a Linux host without user namespace mapping, files
  created inside the container may be root-owned on the host; rootless Docker or
  podman avoids this. Docker Desktop and Apple `container` handle the mapping
  automatically.
