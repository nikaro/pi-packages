# AGENTS.md

Use plain and simple English. Write comments, commit messages, and docs for a
reader with no access to the conversation.

Use `pnpm` instead of `npm`.

After each change is completed run:

- `pnpm run check`
- `pnpm run lint` (includes the fallow gate)
- `pnpm test`

Ensure there is exactly 0 issues raised.

## Fallow

`pnpm exec fallow` must exit 0. Dead code, duplication, and new complexity
findings fail the run; accepted complexity findings live in
`fallow-health-baseline.json` (identity mode, saved without coverage so the gate
is reproducible from a fresh clone). If the health baseline goes stale — a fix
or rename removed a baselined finding — refresh it with:

    pnpm exec fallow health --save-baseline fallow-health-baseline.json --baseline-mode identity

The baseline must only ever shrink: never re-add a removed finding. In CI,
enforce with `pnpm exec fallow --fail-on-baseline-growth`.

Measured coverage sharpens CRAP scores for analysis but is never part of the
gate. To inspect with coverage after changing source or tests:

    pnpm run coverage
    pnpm exec fallow health --coverage .fallow/coverage-final.json

## Publishing

The monorepo publishes as one npm package: npm installs only the root manifest,
so every runtime dependency imported by shipped package code must be declared in
the root `dependencies`, even though the consuming sub-package also declares it.
Host framework packages are peerDependencies; never remove a root dependency
just because fallow reports it unused.
