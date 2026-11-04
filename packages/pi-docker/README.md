# pi-docker

Runs [Pi](https://pi.dev)'s bash tool and user `!` commands inside a Docker
container, instead of on the host.

The host working directory is bind-mounted at `/workspace`; file changes write
through to the host. The `read`, `write`, `edit`, `ls`, `find`, and `grep` tools
stay host-side and operate on the same working directory, so only command
execution is sandboxed. The container uses Docker's default bridge network with
no TLS interception — no proxy environment variables or certificate authorities
are injected.

## Requirements

- A running Docker daemon (Docker Desktop, colima, OrbStack, …)

## Container image

`node:24-alpine` by default. To use a custom image, set it once in
`~/.pi/agent/settings.json`:

```json
{
  "dockerImage": "myimage:latest"
}
```

or per invocation with the `PI_DOCKER_IMAGE` env var, which takes precedence:

```bash
PI_DOCKER_IMAGE=myimage:latest pi
```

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

- Killing a timed-out or aborted command only kills the local `docker exec`
  client; the command's process may keep running inside the container.
- `PATH` inside the container comes from the image, not from the host.
- File tools run on the host and can read host paths outside the workspace,
  while bash sees only the container filesystem plus the workspace mount.
- If pi is killed hard, the container leaks; remove leftovers with
  `docker rm -f $(docker ps -aq --filter name=pi-docker-)`.
- On Linux hosts without user namespace mapping, files created inside the
  container may be root-owned on the host; rootless Docker or podman avoids
  this. Docker Desktop handles the mapping automatically.
