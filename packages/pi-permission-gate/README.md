# pi-permission-gate

Minimal permissions gate for [Pi](https://pi.dev) with an authorizer chain.

Replaces `@gotgenes/pi-permission-system` with a much simpler implementation.

## Features

- Config-based allow / deny / ask for `bash`, `path`, `external_directory`,
  `external_directory_read`, and catch-all `*`
- Authorizer chain for model-backed review (e.g. `auto-review`)
- Falls back to a themed ask dialog (allow / deny / deny with reason) when the
  chain defers; a reason is forwarded to the model
- Always active — no `--safe` flag

## Install

```bash
pi install git:git.karolak.fr/nicolas/pi-packages
```

The repository root installs both extensions in the monorepo; see the
[repository README](../../README.md) for loading a single extension via filters.

## Config

Create `~/.pi/agent/permissions.json`:

```json
{
  "$schema": "~/.pi/agent/git/git.karolak.fr/nicolas/pi-packages/packages/pi-permission-gate/schema.json",
  "authorizerChain": ["auto-review"],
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
    },
    "external_directory": {
      "*": "allow",
      "/etc/*": { "action": "deny", "reason": "System files" }
    },
    "external_directory_read": {
      "*": "allow"
    }
  }
}
```

Project-local overrides: `.pi/permissions.json` (applied on top of global,
last-match-wins).

### Pattern syntax

- **Glob patterns** with `*` (any chars) and `?` (one char)
- **Literal strings** match exactly or as prefix (`"git status"` matches
  `"git status --short"`)
- **String values**: `"allow"`, `"deny"`, `"ask"`
- **Object values** for deny with reason: `{ "action": "deny", "reason": "…" }`
- **Surface shorthand**: a bare value as a surface's rules means one catch-all
  rule — `"*": "allow"` at the top of `permission` sets the default posture
  for every other tool

### Config validation

The gate fails safe on config errors — every invalid value degrades to `"ask"`
with a `console.error` warning naming the file, surface, and pattern:

- Rule states must be `"allow"`, `"deny"`, or `"ask"`; typos (e.g. `"alow"`) or
  other invalid values become `"ask"`
- Surface values are objects of rules, or a bare rule value as shorthand for
  one `*` rule (`"*": "allow"` at the top of `permission` allows every other
  tool); other invalid values (numbers, arrays) make that surface ask-all
- A file that exists but cannot be parsed, or lacks a `permission` object, is
  treated as broken: a broken **global** config makes every tool call require
  confirmation until fixed (project configs are ignored in that state); a broken
  **project** config is ignored while global rules still apply
- A missing file is normal — the gate simply has no rules at that level

### Surfaces

| Surface                   | Applies to                                                      |
| ------------------------- | --------------------------------------------------------------- |
| `bash`                    | Bash tool commands (parsed into segments for compound commands) |
| `path`                    | `read`, `write`, `edit` tools within the working directory      |
| `external_directory`      | `write`, `edit` tools outside the working directory             |
| `external_directory_read` | `read` tool outside the working directory                       |
| `*`                       | Catch-all for any other tool                                    |

### Command parsing

Bash commands are decomposed before matching:

- **Separators**: `&&`, `||`, `;`, `|`, `|&`, a single `&` (background), and
  unquoted newlines split the command into segments. Each segment is matched
  against the `bash` surface, and a deny on any segment blocks the whole
  command. Redirections like `2>&1`, `&>`, `>&`, `<&` are not separators.
- **Substitution is evaluated, not trusted**: `$(...)`, backticks, and process
  substitution `<(...)` / `>(...)` stay part of their segment, but their content
  is parsed recursively and every resulting segment is matched too.
  `echo $(sudo rm x)` therefore hits `sudo *` even when `echo *` is allowed.
  `$((...))` arithmetic is treated as an inert literal.
- **Unclassifiable commands never allow**: heredocs (`<<`) and syntax the parser
  cannot fully resolve (unbalanced substitution, nesting beyond 8 levels) force
  the ask path — the authorizer chain and then UI confirmation — regardless of
  allow rules.
- **Known limitation**: commands that execute other programs as arguments (e.g.
  `find -exec`, `xargs`) run them within the allow-listed segment; allow-list
  those commands deliberately.

## Logging

All logging goes to `~/.pi/agent/logs/permission.log`, one line per event
with a `[<source>] [<level>]` tag. Companion extensions (e.g.
`pi-permission-auto-review`) share the file through `createLogger(source)`
from [`log.ts`](./log.ts). Levels:

- `[info]` — always on: every deny (rule, authorizer chain, or user), every
  user prompt and its outcome, and config validation warnings
- `[debug]` — verbose tracing of config loads, authorizer runs, and verdicts.
  Set `PI_PERMISSION_DEBUG=1` to enable

Rule-allowed calls and chain-approved asks are deliberately left out of
`[info]` to keep the file small; they appear under `[debug]`.

## Authorizer chain

When a rule says `"ask"`, the gate iterates `authorizerChain` in order:

- First non-defer verdict wins (`allow` or `deny`)
- If all defer or chain is empty, falls back to the UI prompt

Extensions register themselves by listening for the `permission-gate:ready`
event:

```typescript
pi.events.on("permission-gate:ready", ({ registerAuthorizer }) => {
  registerAuthorizer("my-reviewer", async (details, log) => {
    // return { kind: "allow" } | { kind: "deny", reason?: string } | { kind: "defer" }
  });
});
```
