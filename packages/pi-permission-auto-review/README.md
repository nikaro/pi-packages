# pi-permission-auto-review

Zero-config model-backed risk reviewer for any permission ask in
[Pi](https://github.com/earendil-works/pi-coding-agent).

## What it does

Registers as an authorizer chain link named `auto-review` via the
`permission-gate:ready` event. For any permission ask that the gate marks
`"ask"`, it prompts the current model to rate risk and returns `allow`, `deny`,
or `defer`. Every error or timeout defers — no auto-approval on failure.

- No config file
- No model selection — uses whatever model Pi is running
- Self-contained — zero runtime dependencies on other permission packages

## Enable

Install alongside `pi-permission-gate` and add the link name to your config:

```json
// ~/.pi/agent/permissions.json
{
  "authorizerChain": ["auto-review"],
  "permission": {
    "*": "allow",
    "bash": { "*": "ask" },
    "path": { "*": "ask" },
    "external_directory": { "*": "ask" },
    "external_directory_read": { "*": "ask" }
  }
}
```

## Verdict range

`allow | deny | defer`

- **allow** — routine reads, standard build/test/git ops
- **deny** — destructive system writes, credential exfiltration, forced
  recursive root deletion, curl-to-shell, privilege escalation
- **defer** — ambiguous, needs human judgment, or any error/timeout

## Logging

Debug tracing goes to the shared `~/.pi/agent/logs/permission.log` as
`[auto-review] [debug]` lines, alongside the permission gate's — enable with
`PI_PERMISSION_DEBUG=1`. See the
[pi-permission-gate README](../pi-permission-gate/README.md#logging).

## Tests

```bash
pnpm test
```

Type-check:

```bash
pnpm run check
```
