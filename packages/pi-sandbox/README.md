# pi-sandbox

OS-level sandboxing for pi bash commands. Based on
[pi-sandbox](https://github.com/carderne/pi-sandbox) by Chris Arderne, which in
turn derives from the
[sandbox example](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/examples/extensions/sandbox/index.ts)
in pi-mono by Mario Zechner.

Runs bash inside an OS sandbox (macOS Seatbelt, Linux Bubblewrap) via
[@anthropic-ai/sandbox-runtime](https://github.com/anthropics/sandbox-runtime)
(Apache-2.0), and checks every `read`, `write` and `edit` against a list of
allowed paths. Network access is enforced by the OS sandbox itself, from
`allowedDomains` in `sandbox.json`.

Violations are always blocked, never prompted: nothing asks at runtime, and
nothing can widen the sandbox during a session. To change what is allowed, edit
`sandbox.json` — the one deliberate hole, and one the sandbox itself protects
from agent writes.

## Configuration

Config is read from `~/.pi/agent/sandbox.json` (global) and
`<project>/.pi/sandbox.json` (project overrides global). The schema is the
[sandbox-runtime](https://github.com/anthropics/sandbox-runtime) config plus:

- `enabled` (default `true`) — set `false` to run without sandboxing
- `sandboxUserShell` (default `false`) — when `true`, the user's own `!`/`!!`
  shell commands are sandboxed too, including their network access; by default
  they stay outside the sandbox

Network rules (`allowedDomains`, `allowUnixSockets`, `allowMachLookup`,
`allowLocalBinding`) and filesystem rules (`denyRead`, `allowRead`,
`allowWrite`, `denyWrite`) follow the sandbox-runtime schema and support `~`
expansion and `*` globs. Reads follow the OS sandbox: everything is readable
except `denyRead`, and `allowRead` plus write roots re-expose paths inside a
denied region. Writes need an `allowWrite` entry, and `denyWrite` always wins.

## Runtime control

`/sandbox:enable` and `/sandbox:disable` control sandboxing mid-session: off
runs bash unsandboxed, on sets it up again (no restart needed). The override
resets when the session starts or ends — sandboxing then follows the config
again.

The status line always shows the sandbox state: a green closed lock while it is
on, a red open lock while it is off.

## Credits

- Chris Arderne, [pi-sandbox](https://github.com/carderne/pi-sandbox) (MIT)
- Mario Zechner, pi-mono sandbox example (MIT)
- Anthropic, [sandbox-runtime](https://github.com/anthropics/sandbox-runtime)
  (Apache-2.0)
