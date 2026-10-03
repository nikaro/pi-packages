# pi-memory

Gives a [Pi](https://pi.dev) agent a memory that survives compaction: as the
session runs, three small background agents watch the conversation and record
short one-line notes — and when compaction time comes, those notes replace the
conversation instead of a lossy one-shot summary.

## How it works

Memory work happens continuously, in the background, on the session's own model:

- The **observer** reads the recent conversation in chunks and records
  _observations_: one-line notes about concrete events (decisions, errors,
  completions, user statements), each tagged with the ids of the entries it came
  from.
- The **reflector** reviews the active observations and distills them into
  _reflections_: durable facts worth keeping (preferences, constraints, project
  facts).
- The **dropper** runs after each reflection and removes observations that have
  become redundant or superseded, keeping the observation pool small and
  focused.

Each stage fires once enough new tokens have arrived since its last run, and all
three run well before compaction is due. When compaction finally triggers (81K
estimated source tokens since the last one), the hook renders the folded ledger
— reflections plus surviving observations — as the new summary instantly, with
no extra model call. Background failures surface as UI warnings and retry on the
next opportunity.

Memory is stored inside the session file itself, as custom `om.*` ledger
entries. The format is byte-compatible with
[pi-observational-memory](https://github.com/elpapi42/pi-observational-memory)
v3, so sessions that already contain `om.*` entries keep their memory.

`/memory:show` shows the current ledger — the same view the agent receives at
compaction, with dropped observations removed.

Memory is off by default. `/memory:enable` turns it on for the current session;
`/memory:disable` turns it off again. The toggle resets on session start, so
every session starts with memory off. While disabled, no background work runs
and compaction proceeds without the memory summary — Pi's own compaction can cut
ledger entries that were not yet folded in.

## Install

```bash
pi install git:git.karolak.fr/nicolas/pi-packages
```

No settings: thresholds and budgets are fixed at sane defaults and the workers
always use the session model — if the session works, memory works.

A slimmer version of
[`pi-observational-memory`](https://github.com/elpapi42/pi-observational-memory)
(MIT): no settings namespace or worker-model override, no `/om:status` command
with its progress clocks, no recall tool, no clipboard or debug log. The ledger
format and the agent prompts are unchanged.
