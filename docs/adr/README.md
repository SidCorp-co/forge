# Architecture Decision Records

One file per decision: what was decided, the context it was decided in, and what it costs.

## The convention

- **An ADR is immutable.** A decision that changes gets a **new** ADR superseding the old one by
  number, and that ADR carries the why. The superseded one is deleted in the same change: it
  describes code that no longer exists, and a document that cannot be verified is removed, not
  kept as history. An accepted ADR is not edited to match the present.
- **A decision replaced only in part** keeps its status and names the replacement in its header
  (`Superseded in part by`), and the new ADR names what it supersedes in its own `Supersedes`.
- **Numbered `NNNN-kebab-title.md`**, allocated in order, never reused.
- **A rule belongs in the document that owns it** — [`CONTRIBUTING.md`](../../CONTRIBUTING.md),
  [`GOVERNANCE.md`](../../GOVERNANCE.md), [`CLAUDE.md`](../../CLAUDE.md) or
  [`scripts/README.md`](../../scripts/README.md). An ADR records that the rule was **adopted** and
  why. Conflating the two produces either a rule nobody can date or a history that never says what
  is currently in force.

## On the numbering, and an earlier series

This directory is the series of record from `0001`. Readers will meet citations to a different
series: the project's tracker knowledge cites **"ADR 0014"** for the branch name `ISS-<seq>-<slug>`.
Searched on 2026-09-27 at `7a377691e`: no document of that series exists under `docs/adr/` here,
and none in the installed `forge-plugin` copy — `grep -rl 0014` over
`~/.config/forge-runner/marketplaces/SidCorp-co__forge-plugin/plugin`, whose `plugin.json` read
`3.36.192`, matched no `.md` file. The citation resolves to nothing readable. It is recorded here
so a reader stops looking, and so nobody reads `0014` in this directory, when it is allocated, as
that citation's target.
