# pi-caffeinate

Keeps the computer awake while a [Pi](https://pi.dev) agent run is active, then
releases the inhibitor when the run ends.

- Starts an OS sleep inhibitor on `agent_start` and releases it on `agent_end` /
  `session_shutdown` (overlapping subagent runs are counted).
- macOS: `caffeinate -dimsu` (display) or `caffeinate -ims` (sleep)
- Linux: `systemd-inhibit` or `caffeinate`; WSL: Windows `powershell.exe`
  `SetThreadExecutionState`
- Windows: PowerShell `SetThreadExecutionState`
- A watcher kills the inhibitor if the pi process dies, so a SIGKILLed pi cannot
  leave the machine awake forever.
- Shows a coffee-cup (`U+F0F4`) status-line entry in coffee brown while active.

## Mode

`PI_CAFFEINATE_MODE=sleep` keeps the system awake while allowing the display to
blank. Default is `display` (system and display awake).

## Install

```bash
pi install git:git.karolak.fr/nicolas/pi-packages
```

Trimmed derivative of
[`@narumitw/pi-caffeinate`](https://www.npmjs.com/package/@narumitw/pi-caffeinate)
(MIT): no `/caffeinate` command or menu, no settings file, no D-Bus idle inhibit
— mode is chosen once via `PI_CAFFEINATE_MODE`.
