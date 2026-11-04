# pi-gondolin

Runs [Pi](https://pi.dev)'s built-in tools (`read`, `write`, `edit`, `bash`,
`grep`, `find`, `ls`) and user `!` commands inside a local
[Gondolin](https://github.com/earendil-works/gondolin) Linux micro-VM, instead
of on the host.

The host working directory is mounted at `/workspace` in the guest; file changes
under `/workspace` write through to the host. Everything else in the guest
filesystem is ephemeral. Paths outside the working directory resolve to the
guest root, so host files and credentials (for example `~/.pi/agent`) are not
reachable through the built-in tools.

Vendored from the
[pi Gondolin example](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions/gondolin)
(MIT License).

## Requirements

- Node.js >= 23.6.0 (for `@earendil-works/gondolin`)
- QEMU installed through the OS package manager (for example `brew install qemu`
  on macOS)

## Install

```bash
pi install git:git.karolak.fr/nicolas/pi-packages
```

The repository root installs all extensions in the monorepo; see the
[repository README](../../README.md) for loading a single extension via filters.

## Limitations

- Extension and MCP tools still run on the host unless they delegate their
  operations to the VM themselves.
- Commands inside the VM inherit the host process environment; provider keys
  passed through environment variables are visible inside the VM. File-based
  credentials under `~/.pi/agent` stay on the host.
- The VM has network access; Gondolin adds no network policy by itself.
