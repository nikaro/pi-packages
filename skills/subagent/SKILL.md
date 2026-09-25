---
name: subagent
description: |-
  Delegate independent tasks to parallel headless pi instances via pi -p. Use
  when work is self-contained, parallelizable, long-running, or worth isolating
  from this conversation — bulk exploration, code review, test sweeps,
  mechanical refactors.
---

# Subagents

Delegate with `pi -p` (print mode: one run, final answer on stdout), from the
project root:

```sh
pi -p -- "Find every call site of parseConfig() and list file:line with the surrounding condition"
```

## When to delegate

Good: self-contained research, review, bulk analysis, long test runs — anything
describable without referencing this conversation. Not worth it: tasks that need
this session's context, one-liners (booting pi costs seconds), edits to files
being actively edited here.

## Write self-contained prompts

The subprocess starts with no context beyond the project itself (it reads
AGENTS.md and project config from its working directory):

- State the goal, relevant paths, constraints, and the exact output format.
- Attach input with `@path` or pipe it: `git diff | pi -p "Review this change"`.
- Stdout is the only return channel; ask for a plain-text final answer.

## Run in parallel, bounded

Use the bash tool with `run_in_background` for long tasks; keep at most 4
concurrent instances; bound each with a timeout. Chunk big work into per-area
prompts instead of one monolith. Redirect long output to a file:

```sh
pi -p -- "Audit error handling in src/api" > .tmp/audit-api.md
```

For read-only research, strip write access so parallel instances stay safe:

```sh
pi --tools read,grep,find,ls -p -- "Map the auth flow"
```

## Keep it cheap and safe

- `--model <fuzzy-id>` runs mechanical subtasks on a smaller model ; the default
  model is usually right otherwise.
- `--no-session` for throwaway runs; omit it to keep the transcript for later
  inspection.
- Permission asks cannot be answered in print mode: a nested pi hitting an
  unallowlisted command blocks until it is killed. Prefer prompts that stay
  within allowlisted commands, or run those steps in this session instead.
- Include "Do not spawn further pi subprocesses" in delegated prompts — one
  delegation level only.
