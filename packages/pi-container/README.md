# pi-container

Runs [Pi](https://pi.dev)'s bash tool and user `!` commands inside a container,
instead of on the host.

The host working directory is bind-mounted at `/workspace`; file changes write
through to the host. The `read`, `write`, `edit`, `ls`, `find`, and `grep` tools
stay host-side and operate on the same working directory, so only command
execution is sandboxed. The container uses its default network with no TLS
interception — no proxy environment variables or certificate authorities are
injected.

## Requirements

Default runtime — [Apple `container`](https://github.com/apple/container):

- Mac with Apple silicon on macOS 26+
- `container` installed and the system service started
  (`container system start`)

Alternative runtime — Docker:

- A running Docker daemon (Docker Desktop, colima, OrbStack, …)

## Configuration

| Setting            | Env var                | Default          |
| ------------------ | ---------------------- | ---------------- |
| `containerRuntime` | `PI_CONTAINER_RUNTIME` | `container`      |
| `containerImage`   | `PI_CONTAINER_IMAGE`   | `node:24-alpine` |

Environment variables win over settings. Runtimes: `container` (Apple container,
default) or `docker`.

For an image with common build tools:

```dockerfile
FROM node:24-alpine
RUN apk add --no-cache git bash ripgrep
```

## Install

```bash
pi install git:git.karolak.fr/nicolas/pi-packages
```

The repository root installs all extensions in the monorepo; see the
[repository README](../../README.md) for loading a single extension via filters.

## Limitations

- Killing a timed-out or aborted command only kills the local CLI client; the
  command's process may keep running inside the container.
- `PATH` inside the container comes from the image, not from the host.
- File tools run on the host and can read host paths outside the workspace,
  while commands see only the container filesystem plus the workspace mount.
- If pi is killed hard, the container leaks; remove leftovers with
  `container rm -f $(container ls -q --filter name=pi-container-)` or the docker
  equivalent.
- With the docker runtime on a Linux host without user namespace mapping, files
  created inside the container may be root-owned on the host; rootless Docker or
  podman avoids this. Docker Desktop and Apple `container` handle the mapping
  automatically.
