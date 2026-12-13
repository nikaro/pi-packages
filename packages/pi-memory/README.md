# pi-memory

Gives a [Pi](https://pi.dev) agent project memory: as sessions run in a project,
two small background agents watch the conversation and record what could matter
beyond it — practices, conventions, corrections, decisions, completed work. The
result is a staging store, reviewed through `/memory:promote`, from which the
relevant memories graduate into the project's `AGENTS.md`.

## How it works

Memory work happens in the background, on the session's own model, and only when
the project is trusted:

- The **observer** reads the recent conversation in chunks and records
  _observations_: one-line, timestamped notes about concrete events and facts
  (decisions, corrections, commands that worked, completions, user statements),
  each tagged with the ids of the entries it came from.
- The **reflector** periodically reviews the active observations and, in one
  pass, distills durable _reflections_ (preferences, constraints, project
  practices) and prunes observations that have become redundant or superseded.

Every session sees a token-capped digest of the current memories — reflections
plus recent observations — injected into its system prompt, so past sessions
inform present work. Failures surface as UI warnings and retry on the next
opportunity.

The workers run outside the conversation, so their model usage never appears in
its messages. Each worker reports what it spent to the session
(`pi.appendUsage`, pi ≥ 1.8.0) with the stage as the note, keeping the footer's
cost and `/session`'s per-model breakdown honest about background work.

## The staging store

Memories live in the pi global memory directory
(`<agent-dir>/memory/<project-slug>.jsonl`), an append-only ledger that plays
well with git: records can be reviewed in diffs, and a wrong memory is one line
to delete. Concurrent sessions append whole lines, so they cannot corrupt each
other's records.

The ledger holds observations, reflections, and tombstones: dropped observations
(pruned by the reflector) and promoted reflections (moved into `AGENTS.md`) stay
in the history but leave the active pool and the digest.

## Promoting into AGENTS.md

`/memory:promote` reviews the staged reflections and moves the relevant ones
into the project's `AGENTS.md`:

1. Pick the memories worth promoting.
2. The session model rewrites each one as a single imperative rule that matches
   the file's own style — and picks the section it belongs in, or proposes one.
   Memories the file already covers are flagged and skipped.
3. A confirm dialog shows the exact lines and targets before anything is
   written; without a model, memories are placed verbatim by hand.

Promoted memories leave the digest (they are now instructions, and AGENTS.md
already carries them into every session) and stay promotable-by-review: the
file's diff is the review record. `/memory:show` displays what the extension
currently remembers.

## Install

```bash
pi install git:git.karolak.fr/nicolas/pi-packages
```

No settings: thresholds and budgets are fixed at sane defaults, the workers
always use the session model, and memory is always on in trusted projects.

A slim rework of
[`pi-observational-memory`](https://github.com/elpapi42/pi-observational-memory)
(MIT): project-level instead of session-level, no compaction integration, no
recall tool, and a promote flow into `AGENTS.md`.
