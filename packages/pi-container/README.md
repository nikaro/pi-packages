# pi-container

Runs [Pi](https://pi.dev)'s tools inside a [smolvm](https://smolmachines.com)
microVM, instead of on the host.

The host working directory is mounted at the same absolute path inside the
machine, so file changes write through to the host and the same path spelling
works in every tool. Every model-facing filesystem tool — `bash`, `!` commands,
`read`, `write`, `edit`, `ls`, `find`, and `grep` — executes inside the machine.
The pi package itself is mounted read-only at `/pi/package` and the system
prompt's documentation paths are rewritten to it. Loaded skills get the same
treatment: each skill's root directory is mounted read-only under
`/pi/skills/<root-name>` — one share per root, not per skill, because the VMM
caps virtiofs shares — and the prompt's skill locations are rewritten to those
paths, so a skill stays loadable even when its directory on the host is reached
through a symlink (resolved before mounting). Skills that already live inside
the workspace or the pi package reuse those mounts instead. The host temp
directory (`os.tmpdir()`) is mounted read-only at the same path, so pi's
full-output files for truncated tool output — written by the pi process on the
host — remain readable inside the machine. The prompt also states the path
scope: built-in tools run in the machine, MCP tools and other extensions' tools
run on the host, and project paths are identical in both places. Only
`/pi/package` and `/pi/skills` paths need translation when crossing the
boundary. The machine uses its default network with no TLS interception — no
proxy environment variables or certificate authorities are injected.

`ls`, `find`, and `grep` are not part of pi's default tool selection, so they
are registered inactive and only reach the model when the selection enables them
(`--tools`, or the `defaultTools` setting with `"+find"`-style entries). A
running session picks up newly added `defaultTools` entries after `/reload`;
when enabled, the tool names resolve to the machine-backed implementations,
which run inside the machine like the other tools.

## Requirements

The sandbox runs through the
[smolmachines SDK](https://smolmachines.com/docs/sdk) bundled with this package
— no `smolvm` CLI, no daemon, no Docker. The first machine boots an embedded
engine in pi's own process:

- Mac with Apple silicon on macOS 11+
- or Linux x86_64 / arm64 with glibc 2.34+ and access to `/dev/kvm`

Other hosts (Intel Macs, musl-based Linux such as Alpine, Windows without WSL
setup) cannot boot local machines; pi-container then fails at session start with
the reason. The engine ships inside the package — nothing is downloaded at
session start.

## Configuration

Configuration lives in JSON files, not `settings.json`. A global
`container.json` in the pi agent directory (`~/.pi/agent/container.json`) is
merged with a project-level `.pi/container.json` — the project file wins on
every key it sets, and is only read when the project is trusted:

```json
{
  "smolfile": "Smolfile",
  "image": "git.karolak.fr/nicolas/pi-packages:3.0.3",
  "mounts": ["/home/me/.gitconfig:/root/.gitconfig:ro"]
}
```

| Key           | Env var                     | Default                                    |
| ------------- | --------------------------- | ------------------------------------------ |
| `smolfile`    | `PI_CONTAINER_SMOLFILE`     | the package's [Smolfile](Smolfile)         |
| `image`       | `PI_CONTAINER_IMAGE`        | `git.karolak.fr/nicolas/pi-packages:3.0.3` |
| `mounts`      | `PI_CONTAINER_MOUNTS`       | —                                          |
| `env`         | `PI_CONTAINER_ENV`          | —                                          |
| `nodeModules` | `PI_CONTAINER_NODE_MODULES` | auto (JS projects)                         |

Env vars win over both files. `image` overrides the default Smolfile's image and
is ignored when an explicit `smolfile` is configured.

### Smolfile

The machine is declared by a
[Smolfile](https://github.com/smol-machines/smolvm/blob/main/docs/smolfile.md) —
a TOML file declaring image, resources, egress policy, mounts, ports and init
commands. By default that is the package's own [Smolfile](Smolfile) (an OCI
tooling image, outbound network on, workspace and package mounts added by
pi-container) — no project copy is needed. The `smolfile` key or
`PI_CONTAINER_SMOLFILE` replaces that declaration wholesale with your own file
(relative paths resolve against the workspace); the `image` key or
`PI_CONTAINER_IMAGE` swaps just the default declaration's image and is ignored
when an explicit `smolfile` is set.

```toml
image = "git.karolak.fr/nicolas/pi-packages:3.0.3"
cpus = 4
memory = 8192
net = true

env = ["PNPM_HOME=/root/.local/share/pnpm"]
volumes = ["$HOME/.gnupg:/root/.gnupg:ro"]
init = ["apk add docker-cli"]

[network]
allow_hosts = ["pypi.org", "registry.npmjs.org"]
```

pi-container honors a subset of the Smolfile format:

- Workload: `image`, `env`, `user`
- Resources: `cpus`, `memory` (MiB), `storage` (GiB), `overlay` (GiB), `net`,
  `gpu`, `gpu_vram`, `cuda`, `net_backend`, `disk_durability`
- Mounts and ports: `volumes` (`host:guest[:opts]`, host variables like
  `$HOME`/`${HOME}` expanded, `$$` a literal `$`), `ports` (TCP only; `"8080"`
  maps host 8080 to guest 8080, `"8080:80"` maps across, equal-length ranges
  expand one-to-one)
- Provisioning: `init` commands run once as root on the machine's first start; a
  failed init command fails the session start
- Egress: `[network]` `allow_hosts` and `allow_cidrs`

Anything else — `entrypoint`, `cmd`, `[dev]`, `[health]`, `[restart]`, … — is
warned about and ignored. An `[network]` entry pi-container cannot honor
(`block_private`, `deny_cidrs`, `allow_udp`, `allow_private`,
`allow_host_patterns`, `extra_ca_roots`) stops the boot instead: silently
dropping a restriction would leave the sandbox more open than the file declares.
A `volumes` entry without a host path (a plain directory on the machine's disk)
is also refused.

A Smolfile without an `image` key gets pi-container's default tooling image, not
bare Alpine — the sandbox exists to run pi's toolset. The toolset itself stays
in the OCI image built from the package's [Dockerfile](Dockerfile)
(`docker.io/alpine:3.25.0` plus git, bash, node, pnpm, python, uv, go, common
CLI tools, and the language servers backing pi-lsp's catalog — TypeScript,
Python, Go, OpenTofu, Markdown, YAML; rust-analyzer needs a Rust toolchain the
image does not carry): the sandbox boots one ephemeral machine per session and
Smolfile `init` commands re-run on every boot, so moving the installs into
`init` would reinstall the toolset at every session start instead of pulling the
image once. The registry publishes the image as a linux/amd64 + linux/arm64
manifest, so the engine pulls the guest architecture — arm64 on Apple silicon
Macs, amd64 on x86_64 Linux.

### Env forwarding

`env` lists host environment variable names that are forwarded into `bash`
commands (default: none). Only `PI_*` and `AI_AGENT` cross the boundary
automatically; everything else — credentials, agent sockets, host paths — stays
on the host. Listing a name in `container.json` or `PI_CONTAINER_ENV` makes it
available inside the machine for that project. A Smolfile's `env` array sets
static guest variables on every exec.

`mounts` takes extra bind mounts in `host:guest[:opts]` syntax; the env var
carries a comma-separated list.

### Node modules

For JS projects (a `package.json` or `node_modules` at the workspace root) the
sandbox shadows `node_modules` with an empty throwaway host directory mounted at
`<cwd>/node_modules` — the sandbox gets its own install without touching the
host, and it vanishes when the machine stops, so run `pnpm install` inside the
sandbox again after each restart. A single `node_modules` tree can only hold one
platform's native binaries, so host and sandbox `pnpm install` runs never share
state — each side keeps its own platform's binaries from the same lockfile. Set
`"nodeModules": false` in `container.json` (env `PI_CONTAINER_NODE_MODULES=off`)
to share one install with the host instead (only safe when both sides run on the
same platform); `true`/`on` forces the shadow in every project.

## Sandbox event

The extension emits a `container:sandbox` event when the sandbox boundary starts
(payload `{ active: true, runtime, name, guestWorkspace, mounts }`, with
`runtime` being `"smolvm"` and `name` the machine to target, and `mounts`
listing each host bind mount as `{ host, guest, readOnly }`) and
`{ active: false }` when it stops, so other extensions can judge tool calls
against where they actually run. pi-permission-auto-review uses it to rate blast
radius. pi-lsp spawns language servers through a runtime CLI's `exec -i`, which
the SDK-driven machine has no equivalent for, so servers run on the host while
pi-container is active.

## Install

Point the `@nka` scope at the Forgejo package registry (see the
[repository README](../../README.md) for the `~/.npmrc` line):

```bash
pi install npm:@nka/pi-packages
```

The repository root installs all extensions in the monorepo; see the
[repository README](../../README.md) for loading a single extension via filters.

## Limitations

- A timed-out or aborted command is killed inside the machine through the SDK's
  abort path; processes that detached from it may keep running until the machine
  stops.
- A symlink inside a skill directory pointing elsewhere on the host is not
  followed; only the skill directory's own path is resolved through symlinks.
- Only `PI_*`, `AI_AGENT` and the names listed in `env` reach commands inside
  the machine; `PATH`, `HOME`, `TMPDIR` and every other host variable stay on
  the host.
- `find` and `grep` run the image's own `fd` and `rg` with pi's host-tool
  arguments, so their glob and gitignore semantics match the host tools. Two
  ceilings remain: pi's custom-operations contract filters `node_modules`/`.git`
  after fd's result limit, so a search outside a git repo can under-fill that
  limit, and rg always scans everything (the host run kills rg once the match
  limit is proven exceeded).
- Writes inside the machine outside the working directory or `/pi/package` are
  ephemeral and vanish with the machine.
- Command output crosses the SDK's agent protocol as UTF-8 text; byte-exact
  binary output through bash (pipes, redirects) is not preserved.
- Files created inside the machine through a writable mount are owned on the
  host by the guest process's mapping (commonly root); a Smolfile `user` makes
  commands run as a specific uid/gid, and rootless mapping issues are avoided
  where the engine handles it.
