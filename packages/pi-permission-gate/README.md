# pi-permission-gate

A permissions gate for [Pi](https://pi.dev): before a tool call runs, it is
checked against your rules and allowed, blocked, or held for you to confirm.

Replaces `@gotgenes/pi-permission-system` with a much simpler implementation.

## Features

- Rules in a config file decide `allow`, `deny`, or `ask` for `bash`, `path`,
  and any other tool (the `*` catch-all)
- When a rule says `ask`, an authorizer chain can answer first. An authorizer is
  another extension that decides on the gate's behalf — for example the
  model-backed `auto-review`. The rule's `reason` (if any) is passed to the
  authorizers along with the surface and value, so a reviewer can weigh the
  policy's intent — and it is shown in the user dialog when the chain defers
- When nobody in the chain decides, you are asked in a dialog (allow / deny /
  deny with reason); your reason is passed on to the model
- The status bar shows who answers asks: the armed authorizers (e.g.
  `auto-review`), or `manual-review` while manual review is on. While the chain
  runs, the seal icon is replaced by a spinning braille frame
- Always active. `/review:manual` skips the authorizer chain: rules still allow
  and deny as usual, and every `ask` goes straight to you; `/review:auto` hands
  asks to the chain again. The mode resets when a new session starts

## Install

Point the `@nikaro` scope at the GitHub package registry (see the
[repository README](../../README.md) for the `~/.npmrc` line):

```bash
pi install npm:@nikaro/pi-packages
```

The repository root installs all extensions in the monorepo; see the
[repository README](../../README.md) for loading a single extension via filters.

## Config

Create `~/.pi/agent/permissions.json`:

```json
{
  "$schema": "~/.pi/agent/npm/node_modules/@nikaro/pi-packages/packages/pi-permission-gate/schema.json",
  "authorizerChain": ["auto-review"],
  "timeoutMs": 300000,
  "permission": {
    "*": "allow",
    "bash": {
      "*": "ask",
      "git status": "allow",
      "git diff": "allow",
      "sudo *": { "action": "deny", "reason": "No sudo" },
      "rm -r* /*": { "action": "deny", "reason": "Recursive root delete" }
    },
    "path": {
      "*": "allow",
      "*.env*": { "action": "deny", "reason": "No dotenv access" }
    }
  }
}
```

A project can add its own rules in `.pi/permissions.json`. They are checked
after the global ones, and the last matching rule wins, so project rules
override the global ones.

### Pattern syntax

- **Glob patterns** with `*` (any characters) and `?` (one character)
- **Plain words** match themselves, or themselves plus arguments (`"git status"`
  also matches `"git status --short"`)
- **Rule values**: the strings `"allow"`, `"deny"`, `"ask"`, or an object like
  `{ "action": "deny", "reason": "…" }`
- **`timeoutMs`**: how long to wait for a user answer on an ask prompt, in
  milliseconds. Defaults to 300000 (5 minutes). Set to 0 to disable the timeout
  and wait indefinitely
- **Wildcard-leading allow rules on `bash`**: a pattern like `"*git*"` matches
  any command containing that text, so as an allow rule it asks instead of
  allowing. Only the plain catch-all `"*"` allows outright.
- **Surface shorthand**: a surface set to a bare value stands for one catch-all
  rule — `"*": "allow"` at the top of `permission` is the default answer for
  every other tool

### Config validation

When something in a config file is wrong, the gate asks rather than guesses:
every invalid value becomes `"ask"`, and a warning naming the file, surface, and
pattern is printed and logged.

- Rule states must be `"allow"`, `"deny"`, or `"ask"`; a typo like `"alow"`
  becomes `"ask"`
- A surface must be a map of rules, or a bare shorthand value; anything else (a
  number, an array) makes that surface ask for everything
- A file that exists but cannot be parsed, or lacks a `permission` object, is
  treated as broken: a broken **global** config makes every tool call ask until
  it is fixed (project configs are then ignored); a broken **project** config is
  ignored while the global rules still apply
- A missing file is normal — the gate simply has no rules at that level

### Surfaces

| Surface | Applies to                                                                                          |
| ------- | --------------------------------------------------------------------------------------------------- |
| `bash`  | Bash tool commands, checked one command at a time                                                   |
| `path`  | `read`, `write`, `edit`, `grep` tools, by file path (grep's path defaults to the working directory) |
| `*`     | Any other tool, matched by tool name                                                                |

All file tools share the `path` surface, including paths outside the working
directory: with [`pi-container`](../pi-container) loaded, those paths resolve
inside the container and never touch the host, so no separate external-directory
surface is needed. The `bash` surface is the main policy layer on top of the
container, since the container itself enforces no command or network policy.

### Command parsing

Bash commands are split before matching:

- **Separators**: `&&`, `||`, `;`, `|`, `|&`, a single `&` (background), and
  unquoted newlines split the command into its commands. Each piece is matched
  against the `bash` surface, and a deny on any piece blocks the whole command.
  Redirections like `2>&1`, `&>`, `>&`, `<&` are not separators.
- **Commands inside `$(...)`, backticks, and `<(...)` / `>(...)` are checked
  too**: they stay part of their segment, but their content is split as well.
  `echo $(sudo rm x)` therefore hits `sudo *` even when `echo *` is allowed.
  `$((...))` arithmetic is kept as-is, but commands hidden inside it (via
  `$(...)`) are still split and checked.
- **Heredoc bodies are data**: the parser reads each body up to its delimiter
  and skips it instead of treating its lines as commands, so `cat <<EOF` is
  matched like any other command. An unquoted delimiter still has the body's
  `$(...)` and backtick substitutions split and checked, since those run when
  the heredoc is consumed.
- **Commands the parser cannot fully understand always ask**: a heredoc whose
  delimiter is computed (e.g. `<<$VAR`), substitutions that never close, or
  nesting deeper than 8 levels. No allow rule can cover them.
- **Known limitation — commands that delegate**: `git`, `ssh`, `find -exec`,
  `xargs`, `npm run`, `make`, and similar commands can run other programs inside
  the allowed command; think twice before allowing those.
- **Known limitation — deny rules are not guarantees**: a deny rule like
  `"rm *"` does not stop `env rm`, `command rm`, `(rm)`, or `$VAR`. Deny rules
  only catch the literal pattern. If you need strong blocking, use `"ask"` as
  the default and `"allow"` only what you trust.

## Logging

Everything is logged to `~/.pi/agent/logs/permission.log`, one line per event
with `[<source>]` and `[<level>]` tags. Companion extensions
(`pi-permission-auto-review` for example) write to the same file through
`createLogger(source)` from [`log.ts`](./log.ts). Levels:

- `[info]` — always on: every deny (by a rule, by the chain, or by you), every
  question asked and its outcome, and config warnings
- `[debug]` — detailed tracing of config loads, authorizer runs, and verdicts.
  Set `PI_PERMISSION_DEBUG=1` to enable

Calls that rules allow are left out of `[info]` on purpose, so the file stays
small; they appear under `[debug]`. The file also rotates on its own: past 1 MiB
the current file is renamed to `permission.log.1` (the previous generation is
replaced), so it never grows unbounded.

## Authorizer chain

When a rule says `"ask"`, the gate asks each authorizer in `authorizerChain`, in
order:

- The first real answer wins: `allow` or `deny`
- `defer` means "no opinion"; if every authorizer defers, or the chain is empty,
  you are asked

Extensions register themselves by listening for the `permission-gate:ready`
event:

```typescript
pi.events.on("permission-gate:ready", ({ registerAuthorizer }) => {
  registerAuthorizer("my-reviewer", async (details, log) => {
    // return { kind: "allow" } | { kind: "deny", reason?: string } | { kind: "defer" }
  });
});
```
