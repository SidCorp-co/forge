# Forge

**Constitution: [`docs/VISION.md`](docs/VISION.md)** — what Forge is / is not, why, who, and the
principles (incl. `VISION: state-never-lies`, `VISION: kernel-hard-policy-soft`). Intent only: no architecture,
no versions, no roadmap. On intent conflicts, VISION wins — cite it by name, never by section
number.

## Workspace

| Package | What |
|---|---|
| `packages/core` | Hono backend over Drizzle/Postgres, mounting every module's routes from `packages/core/src/route-registry.ts`; also the WebSocket server, the MCP server, and the job pool a master agent claims from. |
| `packages/web-v2` | Vite + React SPA on TanStack Router, built into core's image and served by core (`packages/core/src/web-host`) at `/`. Feature modules under `src/features/<domain>/`. |
| `packages/runner` | Headless Rust `forge-runner` CLI daemon for servers/CI; pairs as a device. |
| `packages/contracts` | Shared cross-app TS types & registries, under `packages/contracts/src/`. |
| `packages/observability` | Shared telemetry helpers (incl. the secret scrubber). |

## Commands

**Work lands in batches, gated once.** The rule is the org's `batch-delivery` (its bar, how a batch
forms and splits, when wide checks run); what follows is only how this repo runs it. Each builder proves what it built by
running it and runs `pnpm test:changed` over its own tree: `pnpm tc:changed`'s typecheck, only
the DIRECT tests of what it touched (a test touched, a test importing a touched file, a test
declaring `@direct-test-of <path>` over it), and archmap, Biome or ESLint, and the release record where a changelog fragment is touched, over the files it touched, never a whole suite. Where a touched path is in
`.forge/high-impact-paths.json` that run adds the direct core integration tests by itself; a change touching shared
logic, billing, permissions or data also runs the whole suite of the module it shares.

**The landing runs the suite once, and CI is what runs it** (owner, 2026-12-23; ISS-2093). The batch
rebased onto the latest `dev` goes up on its branch, and its gate is `ci-passed` green on that exact
sha, from a pull request into `dev` or `gh workflow run CI --ref <branch> -f base=dev`, plus
`pnpm verify`. Tests CI ran on a sha are not run again on it. The record each issue owes is the report of one
`GITHUB_BASE_REF=dev pnpm merge-check --probes <issue id>=<file>`, the flag once per issue, on that same sha: it takes the
tests from `ci-passed`, refused `CI_EVIDENCE_ABSENT` or `CI_EVIDENCE_RED` without a green one, and
runs the typecheck, the kept probes, `pnpm verify`, and a selection no job of that CI run covered. It refuses a branch
behind its base (`MERGE_BEHIND_BASE`) and a claimed
criterion's probe missing or red (`MERGE_PROBE_MISSING`, `MERGE_PROBE_RED`). The report is recorded
with `POST /api/issues/:id/merge-check` on each issue the batch lands (`MERGE_CHECK_ISSUE_NOT_COVERED` for one it does not name), a high-impact mark is refused
without it (`MERGE_CHECK_MISSING`), and then comes one landing, one release and one live judge pass.
A red the batch's own change caused is fixed inside the batch. The whole suite runs on `dev` once a day and on
each `main` release cut's commit; a red there that the batch gate missed widens the selection — a
`@direct-test-of` line on the test that caught it — never the suite.

**A push to `dev` deploys forge-dev** (owner, 2026-10-29): `.github/workflows/deploy-dev.yml` asks
Coolify to deploy and is green only once `/api/version` reports the pushed commit as `sourceCommit`.
No release cut stands between a landing and forge-dev, and nothing waits on a whole suite. The same
workflow starts the whole suite on `dev` once a day (`daily-suite`); it gates no merge and no
deploy, and a red one names the merge that broke it in its `suite-bisect` job (ISS-471).

**A `main` release is cut only on a commit whose whole suite is green.** For X.Y.Z and X.Y.Z-rc.N,
`scripts/cut-release.sh` reads the `whole-suite` check on its commit and refuses
`RELEASE_SUITE_NOT_GREEN` otherwise; with none there it starts one (`-f suite=whole`, about fifteen
minutes) and waits for it, so a cut ends green or red. A `whole-suite` check concluded `skipped`,
which every other run leaves, is no record. `X.Y.Z-dev.N` is a daily snapshot of what forge-dev
served: it folds the fragments and records the version, and reads no suite.

**The gate is CI, not your laptop.** `verify` declares the test suites and the build rather than
running them; CI runs them, and `main` takes no merge whose **`ci-passed`** is red — the one
required check.

**Three jobs run after the merge, not before it** — `core-integration` (four vitest workers),
`whole-tree` and `images` run on every push to `main` and
nightly, and `ci-passed` does
not need them (PRs #814 and #822, filed as ISS-1370 on `main`'s tracker, not forge-dev's; priced in `.forge/conformance.json` `$postMerge`). A red there is fixed forward
by the next run to land: read `main`'s latest run before you push. To run them on a branch before it lands:
`gh workflow run CI --ref <branch> -f base=<the branch it lands on>`.
**A push to `dev` runs none of them**: the merge check below skips them, because a small change never
starts a whole suite (REQ-36 BC-17). What `dev` holds of them comes from the daily whole suite
(`deploy-dev.yml`'s `daily-suite`) and from that dispatch with `--ref dev -f base=dev`; with neither on
a commit, nobody ran them there.

**The Rust runner has its own workflow** (owner, 2026-12-23; ISS-2093): `.github/workflows/runner.yml`
runs its tests nightly on Linux over `dev`, and on macOS and Windows on dispatch; no push, pull
request, whole suite or cut runs them. A change under `packages/runner` dispatches each platform it touched on its branch
before it lands, `gh workflow run runner.yml -f platform=<linux | macos | windows | all> -f ref=<branch>`,
and its landing note carries the run's url. Both triggers read the file on `main`, the default branch.

**On `dev`, a push and a pull request run the merge check and nothing else** — the `merge-check`
job (ISS-472, replacing ISS-118's skip): `pnpm merge-check` on a pull request's head against the
latest `dev`, or on a push over what it landed, and `ci-passed` is red there unless it succeeded,
a skip included. Every other job skips there. GitHub runs a schedule on the default branch alone, which is `main`, and `main`'s
`ci.yml` has no `nightly-fanout` yet, so dev's whole suite comes from `deploy-dev.yml`'s `daily-suite`.

**Green covers the jobs that RAN.** A skipped job passes `ci-passed` (but `merge-check` on `dev`), and `changes` decides which
run: read which ran, not the aggregate alone. A suite the filter should have selected and did not
is the defect.

**`enforce_admins` is `false`** — an administrator can merge past red. Don't.

**A pull request is gated before it lands; a direct push to `main`, after.**

**What makes a run proof is where it ran.** On `dev` the core unit and integration suites and the
web suite are tracked again (ISS-172's QA phase; `pnpm --filter @forge/core test:integration` runs
every migration on a throwaway Postgres, `pnpm --filter web-v2 test` runs the web suite under jsdom),
once a day in the whole suite — not in each run, and not at a merge, where only the direct tests
run.

**The builds do not typecheck** — `@forge/contracts` and `@forge/core` build with `--noCheck`.
`pnpm tc:changed` typechecks the packages your branch touched, and every package importing one by
its manifest or a tsconfig `paths` entry, against the branch it lands on; `pnpm verify` typechecks
those importers too.

Every other command is a `package.json` script — `pnpm run` in a package lists its own, turbo fans
the shared ones out from the root, and `packages/runner` is cargo. Read them there, not here.

## Every gate, six axes

Every gate but the three `$postMerge` names blocks the merge from `ci-passed`, and **that, not
this file, is why they hold** — every threshold, baseline and refusal is enforced by a checker
`pnpm verify` runs, so none is restated here. Six axes: form, knowledge, relations, behaviour,
language, record. `record` owns `CHANGELOG.md` and `changelog.d/`: an unreleased entry is its own
file, `changelog.d/<branch>.<section>.md`, never a line in `CHANGELOG.md`. An axis measures at its weakest gate, and
`.forge/conformance.json` declares each one's level, owner, reason and priced amnesty.

**Do not add a rule to an axis another already owns** — the one rule no checker can enforce,
because it is about where a NEW rule goes.

Which gate owns what, and what each rule was born from: **[`scripts/README.md`](scripts/README.md)**.

## Doing the work

**An issue is one verifiable outcome, and one agent may carry it end to end** — investigate, fix,
check, and bring the fix to the integration mark. You split and group the work inside it; a separate
issue is filed only for priority, a handoff or independent tracking. An independent reviewer or
specialist comes in only where the kind of work needs one, and while a decision waits on a person you
go on with the part that does not depend on it. A small fix with a clear blast radius goes on without
waiting for anyone.

**The fix does what bounds its own impact or proves it, and nothing else.** The guard that keeps the
change from reaching further, the migration it needs, the test that goes red without it: those are
the fix, whatever they cost. A workaround that becomes routine is a defect. Cleanup that can stand
alone is not done inside the fix — it is recorded as debt for the Audit (*A defect you see has a
place*, below). **The bound is the ownership line** — no merging or reverting a shared branch, no
doing another issue's work, no silently overriding a human's decision.

**A trade-off is priced or it is not taken.** `--update-baseline`, a waiver, a skipped test: each
is an amnesty, and it names what was traded, what it costs, and the condition that ends it.

**The loop is Product → Delivery → Release → Audit → Product, and the Product leads**
(`VISION: requirement-leads-delivery`). The Product is requirements, workflows and feedback: work
names the requirement and criteria it delivers, and where the expectation is wrong or missing, the
requirement or workflow is revised first and then built to. Delivery conforms, in the batches above.
Audit is its own job in the cleanup window, apart from delivery: it reads what landed and how it ran,
and what it finds returns to the Product.

**Three marks, never conflated.** An issue closes when its criteria are met in scope. Released, and
confirmed on the target environment by the one live judge after the batch's release, are marks on
the release, never issue statuses: "is it live" is read from the release record, never from
`closed`. A criterion the issue cannot meet is moved out on the record before the close — to the next
batch's issue, a new issue or the requirement — and the close names where each one went.

**Before you change behaviour, know what you are replacing.** Requirement, design, the old logic
this supersedes, the cleanup that removes it — code shipping beside what it replaced leaves two
live paths.

### Refuse by name; never absorb

**This covers kernel input and contract breaks, never how an agent behaves** — an agent that works
the wrong way is not wrong input (last paragraph).

**A loud break beats a silent substitution.** A refactor that cannot do what was asked fails where
the gap is, never at the nearest thing that still returns: do not widen a filter to swallow it, do
not fall back to the path being replaced, do not delete the rows that no longer fit. A migration
aborts the deploy naming the row its new schema cannot represent. A smaller change is not preferred
for being smaller when it preserves a silent fallback.

**Wrong input is refused by name** — what was wrong, where, and what shape is valid. The refusal IS
the deliverable. Do not widen a schema to accept it, do not guess the intent, do not carry a
compatibility branch for a shape that was never legal.

Three things wear that face, and only the first is the caller's:

- **A contract break** → refuse by name.
- **A silence** → OURS, whoever typed the input: a `200` that does nothing, an entry skipped
  *silently, forever*. Fix it to fail loudly, and plant the malformed input to watch it go red
  before the fix counts.
- **An affordance defect** → the wrong use IS the natural reading. One reader misreading buys a
  clearer error; the same affordance biting twice buys a redesign — for an agent, a better tool or
  teaching placed in what it reads as it acts, never a refusal of the use — and "we will document
  it better" somewhere it does not read is how that redesign gets deferred again.

Which you may absorb follows `VISION: kernel-hard-policy-soft`. **Kernel input** — job, session,
run, state, transition, evidence, retry, escalation — has zero tolerance. **Policy input** may
normalize, but an unreported normalization is a guess. A wrong use already load-bearing in the
field is a priced amnesty named with its issue and the condition that ends it. **Agent behaviour
is neither**: an agent that skips a step, picks a worse route or writes a weak reply is answered
with a tool it can call, teaching in the guide, skill or brief it reads, and its result shown to a
person — never with a refusal, a step core takes on its behalf or a hard-coded flow. Find which
text it followed and fix that text first. Safety bars (secrets, credentials, what leaks to a user)
are not behaviour and stay.

### A defect you see has a place

**A defect you have seen may not leave your hands labelled "not mine" and recorded nowhere.** It goes
to exactly one of three places:

- **The fix needs it**, to bound its impact or to prove itself → **fix it**, whoever caused it.
- **It stands alone** → record it as debt for the Audit, with its evidence:
  `POST /api/projects/:id/debts` (`red`, `debt` or `simplify`, where, what, and its impact). It is
  not done inside the fix. A red rated high stays the issue's to fix: the merge check counts it as
  no debt, and the debts door records one with a warning saying so
  (`packages/core/src/cleanup/rules.ts:debtWarnings`). A project that turned fast delivery off takes
  no debt at all.
- **Out of reach** → routed to whoever owns it, by one of the routes the Forge orientation names — core composes it
  (`packages/core/src/prompt/checkout-orientation.ts`) and the runner writes it into `CLAUDE.local.md`.

**Disclosure alone is not a discharge.** A defect recorded on the debt ledger is discharged to the
Audit; a defect only mentioned in a comment is not. "Pre-existing", "untouched" and "out of scope"
are reasons to **record**, never reasons to go quiet or to go green.

**An issue that does leave is written to the mechanism**: the title is the root cause, the symptom
is evidence attached to it and never its Outcome. A fix that cannot be shown closing a reproduced
failure is a guess with a commit message, and a causal chain stated with its gap is a starting
point where the same chain implied whole is a trap.

### forge-plugin: the second half, changed there and landed as a pair

**The driver skill lives in a second repo**, github.com/SidCorp-co/forge-plugin — the `forge` CLI,
the session hooks, and the issue-flow skill every `drive` job runs. It is a Forge project too
(`forge-plugin`, autonomous, pinned to a SHA). Nothing here can gate the pair: a change to the five
driver statuses, the drive prompt or the phase endpoints has a second half there, and nothing here
records the coupling.

**forge-dev's master changes that repo directly** (owner, 2026-11-16): in its own worktree there,
through that repo's gate (`npm run check`, scoped as `node tools/gates.mjs -h` says), landed by its
route (`node tools/run.mjs ship`), recorded on the `forge-plugin` item. A change with a half in each
repo lands as a pair, each commit subject naming the issue key. A defect there is filed as its issue,
and its items are reached with `FORGE_PROJECT_SLUG=forge-plugin FORGE_BORROW_FROM=<the box's
forge-plugin checkout credential> forge-runner api`; the pane's own slug `forge` is refused `PAT_PROJECT_OUTSIDE_FENCE`.

## Green is a claim about one proposition

**A green check is evidence for exactly one thing: that assertion held in the runtime that ran
it.** Where the runtime cannot represent the failure, a pass is not weak evidence — it is none. Ask
what would have to be true for the assertion to go red, **plant exactly that, and watch it go red
naming its own rule**. A test that cannot fail has not been written yet.

Cover the axes, not just the happy path: happy · negative · boundary · extreme/edge · the business
rule itself.

**jsdom lays nothing out, so a screen is proven by use.** Its builder opens a Forge Box on the
worktree's dev server from the first UI change and walks each criterion as a person would (the
`boxes` guide); a render test pins only a rule a person cannot see.

## Documentation is deleted, not carried

**Better no document than a wrong one.** A doc that cannot be verified is removed in the change
that discovers it — no deprecation note, no "may be stale" header. **Where a doc that describes
code disagrees with the code, the code is right**; fix the doc in the same change. **Approved
requirements and workflow designs are the other way round: they are the root, and code that
disagrees with them is drift** — reconciled to the design, never used to rewrite it
(`VISION: requirement-leads-delivery`).

**A proposal is deleted by the change that implements it.** Every `docs/proposals/*.md` opens with
a `**Removed when:**` line naming the issue whose landing deletes it; `check-honest-costs` refuses
one without.

<!-- doc-citation: unchecked `file.ts:symbol` — the NOTATION being defined, not a file this repo holds. -->
Cite a doc claim by identifier or `file.ts:symbol` anchor, **never a line number** — a line number
is stale the moment anything above it moves, and stale in silence.

## Invariants

- **A migration's `when` in `packages/core/drizzle/migrations/meta/_journal.json` must exceed EVERY
  `created_at` already in the target DB.** Drizzle reads the single highest `created_at` once and
  skips lower entries **silently, forever**, so the container starts and serves new code against an
  old schema. **`node scripts/check-migration-order.mjs` prints the number to take** — its
  `Next free:` line is the only place to read one from, and the values are synthetic whole days,
  never a real timestamp. The subject is every open branch, not yours: branches each deriving
  `+86400000` from one `main` all land on the SAME number and whichever merges first silently kills
  the rest. The one thing no gate catches — a merge taken out of the order the checker derived — is
  in `scripts/README.md`.

Where the architecture is going, and what the tree does instead: `docs/proposals/destination/`.
