# pi-caffeinate

Keeps the computer awake while a [Pi](https://pi.dev) agent run is active, and
lets it sleep again when the run ends.

- Starts a system sleep inhibitor on `agent_start` and stops it on `agent_end` /
  `session_shutdown`. Overlapping runs (subagents) are counted, so the inhibitor
  stops only when the last one ends.
- macOS: `caffeinate -dimsu` (display) or `caffeinate -ims` (sleep)
- Linux: `systemd-inhibit` or `caffeinate`; WSL: Windows `powershell.exe`
  `SetThreadExecutionState`
- Windows: PowerShell `SetThreadExecutionState`
- A watcher script kills the inhibitor if the pi process dies, so even a
  force-killed pi cannot leave the machine awake forever.

## Mode

`PI_CAFFEINATE_MODE=sleep` keeps the system awake while allowing the display to
blank. Default is `display` (system and display awake).

## Install

Point the `@nikaro` scope at the GitHub package registry (see the
[repository README](../../README.md) for the `~/.npmrc` line):

```bash
pi install npm:@nikaro/pi-packages
```

A slimmer version of
[`@narumitw/pi-caffeinate`](https://www.npmjs.com/package/@narumitw/pi-caffeinate)
(MIT): no `/caffeinate` command or menu, no settings file, no D-Bus idle inhibit
— the mode is set once with `PI_CAFFEINATE_MODE`.
