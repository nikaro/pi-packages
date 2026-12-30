# pi-footer

A footer for [Pi](https://pi.dev) that keeps the session essentials pinned to
the bottom of the terminal: working directory, git branch with status counters,
a worktree badge, the model, the thinking level, extension statuses, the token
and cost ledger, and a context bar.

The layout adapts to the terminal width. Everything fits on one line when there
is room; as the terminal narrows, sections wrap to more lines instead of being
cut off. Extension statuses wrap word by word, and the context bar fills
whatever space the last line has left (it disappears when there is no room).
Below 150 columns the footer always splits into two lines.

The ledger counts the same usage pi counts in `/stats`: assistant answers, tool
results that report usage, compaction and fork summaries, and standalone usage
entries such as cache warm-ups. Model calls that other extensions make in the
background are not recorded anywhere by pi, so they are not in the ledger
either.

## Install

Point the `@nikaro` scope at the GitHub package registry (see the
[repository README](../../README.md) for the `~/.npmrc` line):

```bash
pi install npm:@nikaro/pi-packages
```

No settings: the split threshold is fixed at 150 columns.

A slimmer version of
[`@pi-archimedes/footer`](https://github.com/danielcherubini/pi-archimedes)
(MIT): it drops the pi-archimedes suite bus (its cost accumulator only ever
received events from the suite's own subagent runner, so it was dead code when
the footer was installed standalone) and the settings file. Two bugs found while
reading the upstream code are fixed: the ahead/behind counters were parsed from
a `git status` line format that `--porcelain=v2` never emits, and the "ahead"
indicator used a theme colour that does not exist, which would have crashed the
render as soon as the first bug was fixed.
