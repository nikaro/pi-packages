# pi-permission-auto-review

Answers permission questions with the model Pi is already running: when the
permission gate has a question, this extension asks the model whether the call
is safe. No setup, no extra model.

## What it does

Registers as an authorizer named `auto-review` through the gate's
`permission-gate:ready` event. For any rule that says `"ask"`, it sends the
command or path to the current model, which rates the risk and answers `allow`,
`deny`, or `defer`.

- **allow** — routine reads, standard build/test/git commands
- **deny** — destructive system writes, reading credentials, forced recursive
  deletes at the root; on the host OS also piping a download straight into a
  shell or running freshly fetched unpinned code (`npx -y`, `pnpm dlx`); inside
  a container the container's own filesystem is ephemeral, so fresh code is
  routine and only reaching the mounted paths (exfiltration, destruction of
  mounted data) is denied
- **defer** — anything unclear or needing a human judgment. Every error and
  every timeout defers too: the extension never approves on failure, it always
  steps aside so you decide
- **sandbox-aware** — when [`pi-container`](../pi-container) is loaded, its
  `container:sandbox` event tells the reviewer that commands run inside the
  container: only the host-mounted guest paths (the `/workspace` mount and any
  extra mounts) can reach the host, while the container's own `/`, `$HOME`, and
  system directories are ephemeral. Without the container, every path is treated
  as a real host path. Each environment's rules are stated inside the review
  prompt's `<execution_environment>` note — the sole authority the reviewer
  applies, so it never weighs rules for an environment it is not in. The mode
  rides along in each ask's log entry as `sandbox: container|os`
- No config file
- No model choice — it uses whatever model Pi is running
- Logging lives with the gate: both write `~/.pi/agent/logs/permission.log`

## Enable

Install alongside `pi-permission-gate` and add the authorizer's name to your
config:

```json
// ~/.pi/agent/permissions.json
{
  "authorizerChain": ["auto-review"],
  "permission": {
    "*": "allow",
    "bash": { "*": "ask" },
    "path": { "*": "ask" }
  }
}
```

## Logging

Every reviewed ask leaves one line in the shared
`~/.pi/agent/logs/permission.log`, next to the permission gate's:
`[auto-review] [info] <verdict> <surface> <value>` — the verdict being `allow`,
`deny` (with the reviewer's reason), `defer`, or `error`. Debug tracing (every
call, timings, raw model answers) goes to the same file as
`[auto-review] [debug]` lines — enable with `PI_PERMISSION_DEBUG=1`. See the
[pi-permission-gate README](../pi-permission-gate/README.md#logging).

## Tests

```bash
pnpm test
```

Type-check:

```bash
pnpm run check
```
