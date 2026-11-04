# pi-gondolin

Runs [Pi](https://pi.dev)'s built-in tools (`read`, `write`, `edit`, `bash`,
`grep`, `find`, `ls`) and user `!` commands inside a local
[Gondolin](https://github.com/earendil-works/gondolin) Linux micro-VM, instead
of on the host.

The host working directory is mounted at `/workspace` in the guest; file changes
under `/workspace` write through to the host. The pi package (README, `docs/`,
`examples/`) is mounted read-only at `/pi/package`, and the system prompt's docs
section is rewritten to those guest paths, so pi documentation stays readable
inside the VM. Everything else in the guest filesystem is ephemeral. Paths
outside the mounted directories resolve to the guest root, so host files and
credentials (for example `~/.pi/agent`) are not reachable through the built-in
tools.

Vendored from the
[pi Gondolin example](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions/gondolin)
(MIT License).

## Requirements

- Node.js >= 23.6.0 (for `@earendil-works/gondolin`)
- QEMU installed through the OS package manager (for example `brew install qemu`
  on macOS)

## Guest image

By default the VM boots Gondolin's default image (`GONDOLIN_DEFAULT_IMAGE`,
`alpine-base:latest`). To use a custom image (for example one built with
`gondolin build --tag myimage:latest`), set it once in
`~/.pi/agent/settings.json`:

```json
{
  "gondolinImage": "myimage:latest"
}
```

or per invocation with the `PI_GONDOLIN_IMAGE` env var, which takes precedence:

```bash
PI_GONDOLIN_IMAGE=myimage:latest pi
```

The selector accepts a `name:tag` ref, a build id, or an asset directory path;
see `gondolin image ls` / `gondolin build --help`.

## Image registry

By default, `name:tag` image refs resolve against Gondolin's builtin registry
(`builtin-image-registry.json` in the gondolin repo). To use your own registry
(for example the one hosted in this repository's [`images/`](../../images)), set
its URL once in `~/.pi/agent/settings.json`:

```json
{
  "gondolinImageRegistryUrl": "https://example.com/pi-packages/images/registry.json"
}
```

or per invocation with the `PI_GONDOLIN_IMAGE_REGISTRY_URL` env var, which takes
precedence:

```bash
PI_GONDOLIN_IMAGE_REGISTRY_URL=https://example.com/registry.json pi
```

The override replaces the builtin registry URL entirely — merge upstream's
`builtin-image-registry.json` into your own if you still want the builtin
images. Locally imported images (asset dir paths, build ids, cached refs) keep
resolving without any registry.

## Install

```bash
pi install git:git.karolak.fr/nicolas/pi-packages
```

The repository root installs all extensions in the monorepo; see the
[repository README](../../README.md) for loading a single extension via filters.

## Limitations

- Extension and MCP tools still run on the host unless they delegate their
  operations to the VM themselves.
- Commands inside the VM inherit the host process environment, except that
  `TMPDIR` and `HOME` are pinned to guest paths (`/tmp`, the guest home) and
  `XDG_*` overrides are dropped — otherwise host paths like `/var/folders/...`
  leak into the VM and land on the small root disk. Provider keys passed through
  environment variables are still visible inside the VM. File-based credentials
  under `~/.pi/agent` stay on the host.
- The VM has network access; Gondolin adds no network policy by itself.
