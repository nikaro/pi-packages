# pi-permission-auto-review

Answers permission questions with a model: by default the one Pi is already
running, or a configured reviewer chain. When the permission gate has a
question, this extension asks the model whether the call is safe.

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
  container: only the host-mounted guest paths (the workspace mount and any
  extra mounts) can reach the host, while the container's own `/`, `$HOME`, and
  system directories are ephemeral. Without the container, every path is treated
  as a real host path. Each environment's rules are stated inside the review
  prompt's `<execution_environment>` note — the sole authority the reviewer
  applies, so it never weighs rules for an environment it is not in. The mode
  rides along in each ask's log entry as `sandbox: container|os`
- **costed** — every model call is recorded into the session's usage stats
  (`pi.appendUsage`, pi ≥ 1.8.0), so review spend shows in the footer and
  `/session` instead of staying invisible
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

## Models

By default the review runs on whatever model Pi is running. Configure your own
reviewer models in `~/.pi/agent/auto-review.json` or, for one project, in
`<project>/.pi/auto-review.json` (the project file wins):

```json
{
  "models": ["anthropic/claude-haiku-4-5", "openai/gpt-5-mini"]
}
```

The models are tried one at a time, in order: the review goes to the first
model, and the next is called only when that attempt fails — times out, errors,
or returns an unreadable answer. A working first model means exactly one model
call, the same as without this config; extra tokens are only spent when earlier
models fail. (Each attempt gets the full review timeout, so a long list delays
the worst case; the gate's own ask timeout still bounds the total.)

The order puts the session's provider first: the first configured model from the
same provider as the model Pi is running leads the chain — that provider is
already authenticated in this session — and the remaining models follow in the
order written. A ref that resolves to no known model is skipped, and if nothing
resolves the review falls back to the model Pi is running. Refs are
`provider/modelId`, resolved through Pi's model registry including
extension-registered providers; a bare `modelId` matches the first model with
that id in the available catalogue. The env var `PI_AUTO_REVIEW_MODELS`
(comma-separated) wins over both files. Every defer, whatever its cause, still
fails closed.

Each attempt gets the review timeout: `"timeout": 60` in `auto-review.json` (env
`PI_AUTO_REVIEW_TIMEOUT`, in seconds), default 120 seconds. The gate's own ask
timeout (`timeoutMs` in `permissions.json`, milliseconds) still bounds the whole
chain.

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
