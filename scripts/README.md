# scripts/

Project-level utilities. Each script has a comment header explaining its contract. A checker whose verdict is worth testing keeps that half in `lib/` — the CLI spawns, reads the tree and exits, none of which a test can call.

## Every gate, six axes

Each gate sits in `ci-passed`'s `needs` **and** is named in its result loop. Both halves are
load-bearing: `ci-passed` runs `if: always()`, so a job listed in `needs` but absent from the loop
completes, is ignored, and cannot fail the gate. `archmap` was in exactly that state — measured
2026-08-13, documented as the relations gate the whole time it could not block anything.
`verify --ci-parity` now fails on the mismatch.

**Three jobs gate nothing, on purpose, since PRs #814 and #822** (ISS-1370 on `main`'s tracker, not forge-dev's): `core-integration`, `whole-tree`
and `images` run on every push to `main` and
nightly, never on a pull request or a push to `dev` (its evidence is the daily whole suite or a dispatch), and sit outside `ci-passed`'s `needs`. A red there is fixed forward
by whichever run lands next. The owner ruled it for forge-dev while it is a beta with no production;
`.forge/conformance.json` `$postMerge` names the three, what the move costs and what ends it, and
conformance-audit R12 fails on a job that is in no list or in two. **Three more gate no merge
either**: `whole-suite`, `suite-bisect` and `nightly-fanout` run only in a whole-suite run, declared
in `$wholeSuite` (ISS-471) — see *whole-suite.mjs* below. So the `selection` row
below measures after the merge, not before it.

**The Rust runner is in no job of `ci.yml`** (owner, 2026-12-23, ISS-2093): `.github/workflows/runner.yml`
runs its gate nightly on Linux over `dev`, and on Linux, macOS or Windows as a dispatch names. Nothing
else starts it and nothing waits on it: the whole suite and a release cut run no runner test. When a change must dispatch it is
[`CLAUDE.md`](../CLAUDE.md)'s, *Commands*. Its Linux leg also clippies `x86_64-pc-windows-gnu` and
`x86_64-apple-darwin`, the class of #816, an unused import behind `cfg(windows)`; CRLF, path separators and
temp-dir symlinks, the class of #811 and #813, show only on the platform's own leg. What holds the
runner unasked is `check-runner-gates.mjs` and the touched modules' tests in dev's merge check, and
`runner-release.yml`'s own `check` job (fmt, clippy and the whole test run on Linux), which every
published binary passes first. The price is in
`$postMerge.$costs`.

`core-integration` runs four vitest workers (`VITEST_MAX_WORKERS: '4'` on the job): on GitHub's
4-CPU runner `packages/core/vitest.integration.config.ts`'s own count reads one, and each file works
in its own database cloned from the migrated template, so four share the run's one Postgres.

**The three run on a branch before it lands when somebody asks**:
`gh workflow run CI --ref <branch> -f base=<the branch it lands on>`. A dispatched run takes all three
— `core-integration`, `whole-tree` and `images` — with no path filter
deciding, as the nightly one does, and `ci-passed` needs what it needs on a pull
request. `base` is required and has no default, because every delta-scoped gate measures against it
and GitHub cannot know where a dispatched branch lands — the dispatch row of the merge-target table
below.

Every gate that drifted did so while documented and non-blocking — biome to 366 errors, `typecheck`
to 84, the two length rules to 143 — and each stopped drifting the day it was baselined and gated.

**An axis measures at its weakest gate.** Reporting the strongest would let one locked checker hide
a sibling that stopped blocking, which is the whole failure mode here. `form` is gated six times
(biome for `core`'s rules · ESLint for `web-v2`'s code standard, the two length rules among them · a bare
`biome check scripts` for the checkers themselves ·
`check-provider-literals` for where an integration provider may be named and where core may call out · `check-integration-declarations`
for whether each provider declares the fields the generic paths read · `check-outbox-consumers` for whether every outbox event type names a consumer),
`behaviour` three times (reachability · signal · outside reads) and `knowledge` six (honest
costs · the PAT permission surface · whether one question
in the source has more than one answer · whether a document's citations of this repo's own files
are still true · whether the published API and MCP contracts are what the code serves · whether
every pattern catalog entry names a reference, a test shape and a checklist that exist).

**`record` is the axis that was missing.** The other five each own a property of the code, and on
2026-08-28 commit `3df9a8e9` removed 1,034 lines from `CHANGELOG.md` inside a commit about dangling
docs pointers whose message never named the file. Every gate above ran on that change and every one
passed, because the external record of what shipped belonged to none of them.

| Axis | Gate (CI job) | Owns | Must not touch |
|---|---|---|---|
| format + lint | `biome check src` — `core`; `eslint src` — `web` | whitespace, import order, recommended rules, every one at `error`. `core` freezes nothing. `web-v2` holds its code standard (`packages/web-v2/CODE-STANDARD.md`: React and compiler rules, TanStack Query, Next, a11y, type-aware TypeScript, feature and design-layer boundaries, the UI stack bans), with today's violations frozen in `packages/web-v2/eslint-suppressions.json` | comment content |
| size | `biome check src` — `core`, and over `packages/observability` in the same job; `eslint src` — `web` | file & function length: `core` holds biome's two length rules at `error`; `observability` holds the file rule alone (500 lines, `error`; formatter and every other rule off); `web-v2` holds them as ESLint's `max-lines` and `max-lines-per-function` | anything else the linter checks — that is the row above |
| checkers | `biome check scripts` — `conformance` | the files in `scripts/` that implement every other gate | anything under `packages/` |
| lazy init | `check-lazy-module-init` — `conformance` | whether a read of `env` or `db` runs when a core module is merely IMPORTED | what the value is once read, or whether a caller should be reading it at all |
| provider literals | `check-provider-literals` — `conformance` | whether a provider's name (`coolify`, `sentry`, …) is written outside the locations `.forge/conformance.json` allows WITH a reason: that provider's own directory, the registry, the schema and contracts vocabularies; and whether core imports a vendor SDK `egress.vendorSdks` lists outside `packages/core/src/integrations/`, beyond the exceptions `egress.exceptions` names with a reason (ADR 0006) | whether a name allowed there is USED correctly; and `agent`, which this repo also spells as an actor, an author and a principal — excluded by name, with its reason and its retirement condition printed on every run; and the global `fetch`, which is `check-module-shape`'s |
| declarations | `check-integration-declarations` — `conformance` | whether every provider in the live registry carries the capability, schema and agent-path fields the generic paths read — including a non-empty `justification` on a `direct-mcp` arm, since that arm puts a project's credential on a runner box | which archetype a provider SHOULD be — that is the declaration's author's, and review's |
| comment budget | `check-comment-budget` — `lang-check` | whether a hand-written JavaScript or TypeScript file of 50 or more non-blank lines carries more than 2% comment lines (REQ-140 BC-5, ISS-2029): a comment line is a non-blank line with prose comment text, whole-line, inside a block or trailing; a lint or type suppression, a `@direct-test-of`, `@direct-test-when` or `@gate-input` declaration, a shebang and a licence header are directives and not counted; a generated file follows its generator's rule and is printed as left out. A file over the budget fails by name unless `.forge/comment-budget-baseline.json` freezes it, and a file past its frozen number fails, and so does an entry that covers nothing, so the baseline only falls | whether a comment is the right one to keep; tests are measured like any file, since an exception for a class of file is the owner's; Rust and SQL files, which the scanner does not read; a comment in prose that is not code (Markdown) |
| outbox consumers | `check-outbox-consumers` — `conformance` | whether every type in `packages/contracts/src/outbox-events.ts:OUTBOX_EVENT_TYPES` names at least one consumer in `packages/contracts/src/outbox-consumers.ts:OUTBOX_CONSUMERS`, refusing each that does not as `OUTBOX_EVENT_UNCONSUMED <type>` (REQ-12 BC-18, ISS-1175); both registries are read with the TypeScript parser, and a value it cannot count stops the check | whether a consumer named there is registered, which the outbox workers refuse at start; whether a type is emitted at all; how many events one act emits |
| PAT surface | `check-pat-surface` — `conformance` | whether every route the running app serves under a project-reach permission reaches the PAT fence, `packages/core/src/credentials/pat-scope.ts:fencedProjectIds`, one route at a time: the routes come from `app.routes` under the contract generator's hermetic environment, each is matched to a registration the TypeScript checker finds from `packages/core/src/index.ts` (through `.route()` nesting and a router handed to a registering function), and it is fenced only when that registration's own handlers, or a middleware its router registered before it on a covering pattern, call the fence through calls the checker resolves to declarations in `packages/core/src`. Reachability is per FUNCTION: a module holding one fenced function lends nothing to the functions beside it, which is how ISS-28's planted route passed the file-level check this replaced. A served route no registration spells is refused, never skipped; a path in `PAT_UNGRANTABLE`, or on the gate's short EXEMPT list of routes that read no project's data, is not walked | whether a given fence is correct — a handler that reads the fence for one project and then serves another passes; a call through a value the checker cannot resolve reaches nothing, so that gap errs red, never green |
| status tuples | `check-status-tuples` — `lang-check` | whether one question has more than one answer: two declarations holding the same status tuple, or a status-literal array written inline where a named constant for that tuple already exists. Compares by VALUE, not by name, in either quote style, and reads the five vocabularies out of their machines (`packages/contracts/src/issue-machine.ts`, `packages/contracts/src/job-machine.ts`, `packages/contracts/src/session-machine.ts`, `packages/contracts/src/run-machine.ts`, and the steward run states in `packages/contracts/src/steward.ts`) rather than carrying a copy. It scans `packages/core/src`, `packages/contracts/src` and `packages/web-v2/src`: a browser file answering a question core already answers is the same defect as a core file doing it. A declaration reaches it by three routes — an array literal, a `new Set(...)` of one, and a `Record<…Status, boolean>`, whose `true` keys are a tuple written as a classification. A `status-tuple: differs` marker excuses a declaration only against a peer it NAMES, because a reason written about one neighbour is no excuse against a different one. And one NAME answers one question: a name holding two different tuples is refused whatever the markers say, because two answers under one name never collide by value — which is exactly how `packages/core/src/pipeline/runs-rollup.ts` held a three-member `LIVE_JOB_STATUSES` beside the four-member one with this gate green | whether a tuple's MEMBERSHIP is right; SQL string literals including `ARRAY[…]`, type unions, a tuple written as an object-literal value, which is a table row rather than a named question, and a `Record<…Status, T>` for any `T` but boolean, which is a lookup table rather than a yes/no question. In a test file it reads `.each` case lists ONLY: that list is the domain the test claims to cover, while every other tuple there is the assertion itself, which importing the constant would make vacuous. **Nor a copy that has already drifted**: two answers to one question whose members no longer match do not collide, so this catches a second declaration before it rots and never after; one declaration per vocabulary, its machine in `packages/contracts/src/machines.ts`, is what keeps a pair from forming |
| doc citations | `check-doc-citations` — `lang-check` | whether a document's citation of a file in this repo is still true: a path no tracked file carries and an anchor whose file does not hold that symbol each fail, a line-number citation fails because `CLAUDE.md` already forbids one, and a live citation whose target was changed after the document was comes back on the worklist without failing. Resolves in two scopes and no third — the document's own directory and its package — with a root-written path resolved exactly or not at all, so no namesake can stand in for a deleted file and no part of resolution reads whether the target is present. An excusal names the tokens it excuses. A `VISION: <name>` citation, with or without backticks and in any tracked text file (a code comment as much as a document), fails where its name is not one of the bold principle names in `docs/VISION.md`'s Principles section, and a citation by number (`VISION №n`, `§n`, `#n`) fails because VISION forbids one; a VISION whose Principles section is missing or yields no names fails the gate rather than passing every citation | a document's PROSE, which no machine can check; a count or a number in a document; whether a symbol that still exists still means what the sentence says; `CHANGELOG.md` and `docs/proposals/`, each excluded with its reason in `.forge/conformance.json`, for VISION citations too; `docs/VISION.md` itself, which defines the names |
| API contracts | `check-api-contracts` — `conformance` | whether `packages/core/contracts/forge-api.openapi.json` and `forge-mcp.tools.json` are byte for byte what the generator writes from the running app, naming each route (`METHOD /path`) or tool that was added, removed or changed and the JSON pointer where it differs; whether every mounted route and served tool is describable at all — one the generator cannot describe is its refusal, never an omission; and whether each artifact's semver version is the one its change since the base owes, which the generator derives with the differ an interface upload is measured by (oasdiff, and a JSON Schema differ for the tools) | whether a route's contract is GOOD — a response schema, a missing validator, a description; and whether the differ's breaking/additive classification is right, which is the differ's |
| pattern catalog | `check-pattern-catalog` — `lang-check` | whether every page under `docs/patterns/` (REQ-36 BC-3, BC-4) names its change kind, the issue that introduced it, a `## Reference` of tracked files, a `## Test shape` naming a tracked reference test, and a numbered `## Review checklist`; whether the index links every page; whether every change kind `.forge/conformance.json` declares has a page; and whether `packages/contracts/src/pattern-catalog.ts`, the catalog core reads to tell a catalogued pattern from a new one, is what the pages say (`--write` regenerates it) | whether a reference is a GOOD one, or a checklist line the right one — that is the new-pattern reviewer's; module shape, which is `relations`' and which the core-module page points at rather than restates |
| teaching literals | `check-teaching-literals` — `conformance` | whether what teaches an agent sits in core source (REQ-140 BC-1, BC-2): a string or template literal of 250 characters or more under a guide or prompt file, or the value of a `*_GUIDE`, `*_PROMPT`, `PERSONA`, `CONDUCT` or `METHOD` declaration, in a file `.forge/teaching-literals.json` does not name (`TEACHING_LITERAL_IN_CORE`), past its entry (`TEACHING_LITERAL_GREW`), or an entry above what is held (`TEACHING_BASELINE_STALE`), so the baseline only falls; files over the 16384-byte session budget are listed on every run | what the teaching says, or whether a short refusal is the right one; a contract message and a safety bar stay in core |
| costs | `check-honest-costs` — `lang-check` | whether `docs/VISION.md` and every `docs/proposals/*.md` price what adopting them costs; and whether every file directly under `docs/proposals/` opens with a `**Removed when:**` line naming at least one issue key, the issue whose landing change deletes the file (`docs/proposals/destination/` is exempt) | whether the price stated is honest, or whether the named issue really carries the condition — that is review's |
| relations | `archmap check` + `check-module-boundaries` + `check-module-shape` + `check-root-dependencies` + `check-hand-kept-inventories` — `archmap`; `tc-changed --consumers` — `pnpm verify` | which requirement or workflow step every core module, web-v2 feature and runner crate serves (`check-module-shape`'s trace); which module may depend on which: archmap's contracts, and pattern v2's context direction, kind direction, runtime cycles between modules, face-only access, adapter ports and read models' declared reads over `packages/core/src`, generated from `packages/core/src/modules.json`; which module may write which table, and where a database call, a refusal and the global `fetch` may be written (`check-module-shape`); which package a root consumer may reach — only one its own manifest declares (`check-root-dependencies`); and whether test code keeps its own list of what a registry registers instead of reading the registry (`check-hand-kept-inventories`); and whether every package importing a changed one still typechecks against it (`tc-changed --consumers`, below) | how a file is formatted; a list in source code, which is a registration or a vocabulary of its own; a classification table keyed by registry names; a status written outside the kernel, which the database refuses (`forge_kernel_status_guard`) |
| slot rule | `check-run-slots` — `conformance` | whether how many subagents a project may run is worked out anywhere but `packages/core/src/devices/run-slots.ts:slotsFor`, called only where a box is worked out (`packages/core/src/devices/run-slots-work.ts`) and at the door that reads the answer (`packages/core/src/devices/run-slots-read.ts`), which never shares out or lends itself (ISS-1994), and whether the box's size (`maxSubagents`, `max_subagents`) is named outside the files `scripts/lib/run-slots-fence.mjs:SIZE_HOLDERS` lists with a reason (ISS-1245: the prose caps it replaced drifted because each master carried its own) | what the rule answers, which `packages/core/src/devices/run-slots.test.ts` holds |
| reachability | `check-test-reachability` — `conformance` | whether every tracked test file is collected, and whether a skipped suite says why | what a test asserts once it runs |
| outside reads | `check-outside-reads` — `conformance` | whether a test reading a file outside its package by path declares it with `@direct-test-of`, so the direct selection runs it on a change to that file alone, and whether the `changes` filter of the ci.yml job running the test matches the declared path, so `main` does too | a read the source does not spell from values it can evaluate; reads inside the test's own package; Rust tests |
| explained outcomes | `check-explained-outcomes` — `verify` | whether the three recorded outcomes that once read without their cause still carry it (`scripts/lib/explained-outcomes.mjs`): `EXPLAIN_CONSTRAINT_UNNAMED` (a test calls `closeBox` past the door and names `boxes_held_chk`), `EXPLAIN_LENT_UNREAD` (a lent run's reason is written, read and served), `EXPLAIN_HELD_UNSHOWN` (a release's held issue is served and rendered with its reason) (ISS-1571) | whether any other outcome is explained; a new case is a line in that file |
| selection | `check-whole-tree-gates` — `whole-tree`, after the merge | whether a test whose input is the whole repository runs on every change: it runs every test carrying `@gate-input whole-tree` under the vitest config that collects it, refuses a declared file that ran no case or failed to load, and refuses an undeclared test that builds a path to the root and lists a directory | which jobs `changes` selects for everything else, and what a declared test asserts |
| behaviour | `check-test-signal` — `lang-check` | whether a test asserts behaviour or restates a declaration | how many tests exist, coverage % |
| language | `check-source-language` — `lang-check`; `check-copy-budget` — `conformance` | English-only source policy; length of web copy strings and of the sentences core writes for pages, empty states, no explaining copy, no copy written inline in source | everything else |
| record | `check-release-record` — `lang-check` | whether `CHANGELOG.md` keeps the heading its five readers parse for, whether a published entry can leave without a declared reason, and what an added or corrected entry may spend | whether an entry is TRUE, or whether a change deserved one — that is review's |

### Why `core` lint prints every diagnostic

`--max-diagnostics=none` is not verbosity, it is the difference between a gate that names its
failure and one that names a bystander. biome truncates at 20 by default and orders by path, not by
severity, so with 399 baselined warnings in `packages/core` the one ERROR that fails the build is
simply not printed. Measured 2026-08-31: a planted format error in `packages/core/src/ws/server.ts` produced
`Found 2 errors.` and **zero** mentions of that file, while the visible diagnostics all pointed at
a test file that was clean and untouched.

### Conformance levels

`.forge/conformance.json` declares each axis's level — `0` no checker · `1` measures, does not
block · `2` baseline the old, block the new · `3` zero violations. Today: form 2 · knowledge 3 ·
relations 2 · behaviour 3 · language 3 · record 3. `conformance-status.mjs` prints
them beside what it measured, so this line is a convenience and that command is the answer.

Level 2 is the claim *"old debt frozen, new debt blocked"*, so each such axis must also name where
its debt is frozen and which direction improves it — `baseline: {path, keyBy, improves}`, where
`improves` is `down` (a per-key number may only fall), `shrink` (a set may only lose members) or
`tighten` (a status may only get stricter). The direction lives in the manifest, not in the
baseline file, because `--update-baseline` rewrites those files and a rule a re-freeze can silently
drop is not a rule.

The manifest also declares a `profile` — the shape the whole repo claims, never the tools it uses:
`baseline` one axis measures · `standard` two axes block and both meta-checks are present ·
`hardened` every declared axis blocks and every `ci-passed` needs-job is asserted. Today: hardened.

### Why reachability is prior to behaviour

`check-test-signal` scopes itself to what a runner collects, so it measured 493 files while
`packages/tests` held 64 that no runner collected — a checker cannot see what it is not given.
Frozen at zero on 2026-08-25, the one day it cost nothing: 495 tracked test files, 495 collected.
Declared skips live in `.forge/test-skips.json` with a reason each, because *"waiting on ISS-214's
endpoints"* is what the device-runner E2E said for months after those endpoints shipped.

### Why a whole-tree test is selected by its own declaration

`changes` selects a job by the paths a pull request touched. That is right for a test of one
module and wrong for a guard that walks every file: #710 changed only documents, `core` was
skipped, `ci-passed` read the skip as a pass, and the guard the document broke left `main` red for
the next branch to find (ISS-1314). A path list in the workflow would repeat that one directory
later, so the declaration lives in the test and moves with it. The root-walk refusal is a backstop
on the declaration and never the selection; over-declaring costs seconds. It decides "reaches the
root" by what a test's run really lists, never by reading its source: `lib/whole-tree-guard.mjs`
watches the `node:fs` listing calls, spawns and workers of the test's process and of every Node
process it starts, and `lib/whole-tree-shell.mjs` reads each spawned program by its argv or shell
string, counting what it cannot evaluate — a substitution, a program, git subcommand or setting it
does not know — as the root. Three readings of the source by its spellings each passed one they had
not listed (ISS-1314). `import.meta.glob` is the one text read, in every tracked file, since vite
expands it before the test runs and accepts only literals. The guard's own files select `core`,
`core-integration` and `web`, the three jobs whose suites it runs in. A test reading one NAMED file
outside its package is not this checker's, and neither is what no observer inside the test sees —
native code, and a listing delegated to a process the test did not start. The named file is
`check-outside-reads`' (below). The other two have no observer inside a test: closing native code
needs every directory enumeration traced at the kernel (`getdents64`) and attributed to one test
file, and a listing made by a process the test did not start is visible only to that process, so
the declaration written by whoever knows what the service reads is the guard for both. A git call is
judged by the config a fixture may set, `lib/whole-tree-shell.mjs:REPO_CONFIG_KEYS`, a hand-kept
allowlist: a fixture key off it is refused even when it runs nothing, so each such key is one
reviewed line there or a declaration on the test.

The guard keeps each worker's child logs in a directory of its own,
`<tmpdir>/forge-whole-tree-guard/<pid>-<random>`, and the worker removes it as it ends — on
`SIGTERM`, which is how vitest ends a fork and which runs no exit handler. A worker killed before it
could leaves a directory named for a process that is gone, and the next guard to start reaps it by
that name (`whole-tree-gates.mjs:reapGuardDirs`). A directory per worker that nothing removed piled
up to 598,704 on one box (ISS-1315).
The guard before that left each worker's directory as `<tmpdir>/whole-tree-guard-<random>`, a name
that carries no process; a guard starting removes one that nothing has written to for a day
(`whole-tree-gates.mjs:reapLegacyGuardDirs`). This box held 16,346 of them on 2026-11-08 (ISS-1059).

### Why size is its own row

biome **declares** the two length rules (a file over 500 lines, a function over 150) but has no
baseline, so while debt existed the only choices were `warn` (nothing held) and `error` (every build
red). `packages/core` drained to zero first; `packages/web-v2` held them at `warn` over a frozen
per-file ratchet until its last offender was split, and now holds them at `error` too. Size is its
own row because it is the one biome rule this repo ever had to freeze; today it has no checker of
its own, and a new over-long function fails the package's `lint` like any other rule. Since
2026-10-10 `web-v2` lints with ESLint, which holds the same two limits.

The `web-v2` biome formatter stays **off** on purpose: enabling it is a 313-file, 22k-line diff that
would bury every real change under it. Its biome linter is off too, so ESLint alone reports there.

### web-v2 lints with ESLint

`packages/web-v2/eslint.config.mjs` enforces `packages/web-v2/CODE-STANDARD.md` with each library's
own plugin: typescript-eslint (type-aware), react-hooks with the React Compiler rules, @eslint-react,
@next/eslint-plugin-next, @tanstack/eslint-plugin-query, jsx-a11y, sonarjs's cognitive complexity
and eslint-plugin-boundaries (a feature imports another only through its index file;
`src/components/ui` only through `src/design`). `no-restricted-imports` and `no-restricted-syntax`
carry the UI stack bans in `src/features`, and `packages/web-v2/eslint/ui-grammar.mjs` refuses a
component named after a layout word unless `packages/web-v2/eslint/ui-grammar-allowlist.json` gives
a reason. A preset's `warn` is
raised to `error`.

The existing tree's violations are ESLint bulk suppressions in `eslint-suppressions.json`: a file
that gains a violation of a rule fails, and `form`'s `down` baseline refuses a re-freeze that raises
a count. `pnpm --filter web-v2 lint:inventory` prints every violation, frozen or not, per rule and
per feature. That is the UI sweep's worklist. When it reads zero, the suppressions file is deleted
and `form` returns to 3.

### Declared severity downgrades

`packages/core/biome.json`'s first `overrides` block is scoped to `**/*.test.ts` and
`**/tests/**`: `suspicious/noThenProperty` goes `off` for Drizzle's thenable query builder. It is a
downgrade of a rule the preset makes an error, so it belongs in this accounting rather than only in
the config — an undocumented severity downgrade is how an axis stops meaning what its row says.

### Do not add a rule to an axis another already owns

- **One linter per package on the LENGTH axis.** biome >= 2 covers `noExcessiveLinesPerFunction`
  and `noExcessiveLinesPerFile` for `core`. `web-v2` holds the same two limits in ESLint, with its
  biome linter off. `eslint-module-shape/` holds no length or comment rule. Two linters holding one
  axis in one package means two configs drifting apart.
- **No comment rules in biome, or anywhere.** A density or run-length rule cannot tell
  documentation from noise on its own: a 19-line `/** */` block above a function can be
  documentation, and 19 comment lines to a counter are not.
  The comment-grammar gate removed in ISS-1029 flagged prose that was right more often than prose
  that was wrong, and a checker at that noise level teaches the reader to skip it. The
  comment-budget gate that followed it was removed by the owner on 2026-10-04 with the rest of
  codemap. Comment content is review's.
- **No `biome.json` comments.** A comment inside it makes biome **silently ignore the whole
  enclosing block** — no config error, the `overrides` just stop applying. Put the reasoning in the
  commit message.

### archmap

`.arch.json` declares each contract `draft` or `locked`; `archmap lock <id>` (0.1.4) freezes that
contract's current violations into `.arch.baseline.json`, which is what lets a rule with existing
debt block the *next* violation instead of waiting for someone to fix all of them first. The last
`draft` contract, `no-coordinator-blob`, locked that way on 2026-08-25 with 13 frozen — so every
declared contract now blocks. That file is declared in `conformance.json` under `improves: down`,
because without a direction `archmap lock` is an amnesty button.

Exit codes: `0` clean · `1` a new violation · `2` **the gate could not run** (bad flag, unreadable
manifest, a scope matching no files). Never read `2` as a pass — it is the 1-vs-2 split every checker
here uses.

`.arch.json` declares `tsConfig: .arch-tsconfig.json`, and that line is load-bearing:
dependency-cruiser runs with `--no-config`, so without it nothing resolves through a tsconfig
`paths` alias — and an unresolvable edge is **dropped, not reported**. Measured 2026-08-23: 841 of
997 unresolvable edges were `web-v2`'s `@/*`, i.e. effectively that whole package's graph, while
three contracts over it sat `locked` and passed on nothing. With the map: 5,206 edges resolved, 170
unresolvable of 5,376 possible (3.2%) — all of them node_modules subpath exports, which belong to no
module. Audit rule R7 holds the ceiling, because `.forge/archmap/` is vendored and a re-vendor could
drop the support without a single test going red.

### check-module-boundaries

Pattern v2's import rules (ISS-184, ADR 0008). The rule set is generated from
`packages/core/src/modules.json` on every run, so a kind or a context is declared once and never
restated in a config file. Two dependency-cruiser cruises over `packages/core/src`, tests excluded:
one over every import for `context-direction`, `kind-direction`, `face-only` and `adapter-port`, and
one over the imports that evaluate at load (no type-only, no dynamic) for `runtime-cycle`.
dependency-cruiser keeps a single cycle per import, so filtering that cycle by type in one cruise
would hide a runtime cycle behind a found one through a type edge; the second cruise is what
prevents that.

`undeclared-read` (ISS-188) is the one rule that is not an import: every read model file is scanned
for the declared tables it SELECTs, a raw SQL `FROM` or `JOIN` naming one or a value import of one
from a schema file (`lib/module-shape.mjs:tableReads`), and each must be under the read model's
`reads` (or its own `projections`) in `modules.json`. Its keys are `<file> -> <table>`. A declared
read that no file of the read model SELECTs, and whose owner's read files it does not import, is a
<!-- doc-citation: unchecked `read.ts` `read/` — file-name patterns a module may use, not paths in this tree -->
declaration fault. A read model's import of an owner's read files (`read.ts`, `<x>-read.ts`,
`read/`) for a table it declares is exempt from `face-only` and `context-direction`
(`lib/module-boundaries.mjs:readFilePattern`).

Nothing is frozen: every rule is at zero, and no flag or file can admit a violation. Exit `1` on a
declaration fault or any violation, each printed as `<rule>: <importing file> -> <imported file>`;
exit `2` when it cannot run.

### check-module-shape

Pattern v2's declaration and semantic rules (ISS-196, ADR 0008). It first refuses a
`packages/core/src/modules.json` that contradicts itself (`lib/module-shape.mjs:parseDeclaration`)
<!-- doc-citation: unchecked `index.ts` — the file name every module must have, not a path in this tree -->
or leaves a directory under `packages/core/src` with no kind, a kernel, domain, read-model, adapter
or door module with no `index.ts` (`face`, REQ-12 BC-13, `lib/module-shape.mjs:faceFindings`; the
refusal names the module and its kind, and a platform module is a leaf that needs none), and a
`global-fetch` allow entry or
a `table-writer` generic entry naming a file that no longer exists. Then it runs ESLint with
`eslint-module-shape/eslint.config.mjs` over `packages/core/src`, tests excluded, with type
information from `packages/core/tsconfig.json`:

- `table-writer`: an `insert`, `update` or `delete` on any value whose type is a Drizzle
  `PgDatabase` or `PgTransaction`, whose argument's type is a table (its SQL name read from the
  table type, so an alias or a variable holding the table is the table), and raw SQL in a `sql`
  template or `sql.raw` that writes a declared table, a `${table}` interpolation included — each
  outside the module `modules.json` names as the table's owner. A write whose table type does not
  carry its name (a `PgTable` parameter) is refused too, since its owner cannot be judged, except
  in a file the config's `generic` entries name with their `why`: the kernel's one status writer
  (`packages/core/src/lifecycle/transition.ts`), which writes whichever machine's table moves. A
  write to a concrete table there is still judged.
- `route-query`: a database call on a value of either type in a route file
  (`lib/module-shape.mjs:isRouteFile`).
- `refusal`: an `HTTPException` with any 4xx but the transport ones (400, 401, 404, 405, 413, 415,
  429; a 410 is none of them), an `Error` subclass outside platform and adapter modules and, in
  those, one named `*Refus(al|ed)`, `*InputError` or `*InvalidError` (a subclass of `RefusalError`
  is the shared path), a thrown `"<CODE>: …"`, a refusal-code list declared in core, and a
  `c.json(…, <rule status>)` body built by hand.
- `global-fetch`: a reference to the global `fetch` (scope analysis, so a local binding is not
  it) or `globalThis.fetch` outside an adapter module, beyond the config's `allow` entries, each of
  which must carry its `why`.

Inline `eslint-disable` comments are not read (`noInlineConfig`), so
`.forge/module-shape-suppressions.json`, ESLint's bulk-suppressions file keyed
`<file> -> <rule> -> count`, is the only amnesty. Exit `1` on a refused declaration, a violation
the file does not hold (a file whose count for a rule rose shows all of that rule's findings), an
entry whose count exceeds what occurs (a deleted file included), or a rule whose frozen total rose
over the base revision (`lib/baseline-ratchet.mjs:baseRevision`); exit `2` when it cannot run.
`--prune` drops entries that no longer occur; nothing here adds one, and a hand edit that raises a
rule's total is what the base-revision comparison refuses. `--markers <file>` writes every finding, frozen or not, as the
reconciliation Wrong markers (`lib/module-shape.mjs:markers`). A type-aware run over core takes
about 40 seconds.

**Requirement trace** (ISS-221, `lib/module-trace.mjs`). Before the lint it reads `serves` on every
unit `packages/core/src/modules.json` declares — `modules` (core), `web` (each directory under
`packages/web-v2/src/features`) and `runner` (each crate under `packages/runner/crates`) — against
`.forge/design-index.json`, the requirements and workflow steps of the Forge project that
`refresh-design-index.mjs` writes from the dev API (a `FORGE_TOKEN` run, never verify's).
`trace-empty`: an empty `serves`, or a web feature or crate directory with no entry; `trace-unknown`:
a reference to a requirement that is absent or dropped, a workflow, or a step the snapshot does not
hold; `trace-via`: `via:<unit>` naming a unit that serves nothing directly. A declared web feature or
crate with no directory is refused outright. Nothing is frozen: any untraced unit fails. Planted red before landing: an emptied `labels`, `REQ-999`, a step that does not exist,
`via:pm` (itself untraced), an emptied web feature and a new feature directory with no entry — each
named with its unit and rule, and the three modules that serve through `labels` named under
`trace-via`.

Each rule was seen going red on a planted violation before landing: an aliased table written
through a receiver named `handle`, `UPDATE ${issues} AS i SET`, `h.select()` in a `*-routes.ts`,
`new HTTPException(409)`, an `Error` subclass, a thrown code, a hand-built 422 body, a code list,
and `globalThis.fetch` and a bare `fetch` value, plus a stale and a deleted-file suppression.

### Vendored checkers

**`.forge/` is committed, all of it but the orientation**, which names one Forge instance's
project and is written per checkout into `CLAUDE.local.md` by the runner. archmap is vendored there (`.forge/archmap/`) and the CI job
runs that copy, so a contributor without a global install and the gate are held to the same reviewed
version — bump with `archmap install --force` and commit the result. `.forge/.gitignore` is the only place an exception may be declared,
and it carries the reason; a blanket `.forge/` in `.git/info/exclude` is a **local** rule teammates
never see.

The vendored shim must stay mode `100755` — `git ls-files -s .forge/archmap/archmap` to check. A shim
committed `100644` fails the job with permission denied, not with a violation.

## verify.mjs — the conformance entrypoint (`pnpm verify`)

Run it after you finish coding, before you push — same slot as `pnpm build`. It runs every
conformance check CI runs, in one pass, and reports all of them rather than stopping at the first.

Hooks are an accelerator, never the mechanism: Claude Code hooks need a plugin, git hooks need
`pnpm install` and an env without `SKIP_*`. Anything correctness depends on has to be reachable from
this script with nothing but a checkout and node.

**`pnpm verify --cheap` is the same gate before the land (ISS-2028, REQ-140 BC-4).** It runs every
check that needs at most an install and is quick: no build among its `needs` in
`lib/verify-checks.mjs`, no `readsResults`, no `notCheap`. That is 29 of the 39 checks, with
`ci-parity`, in 22 s at load average 20 on the builder box. `notCheap` is declared by the cargo gates
and the conformance audit, and by three that need only an install and take over a minute alone:
`module-boundaries` (80 s) and `module-shape` (87 s), which resolve core's whole import graph, and
`web lint` (198 s). The stated time is 120 s (`BUDGET_SECONDS` in `lib/verify-checks.mjs`; the whole
`pnpm verify` states 600 s), and each run prints what it took and says so when it ran over.

It is not a second gate: `cheapChecks()` is the one checks list filtered, its last lines name every
check it left to `pnpm merge-check`, and a red it finds is the red `merge-check` and CI find under
the same check's name. Release 0.4.0-dev.1132 is why it holds the install-only ones: the push passed
while the merge check was red on `teaching-literals` and `hand-kept-inventories`, 13 s and 15 s
each. A bare file name that matches several files is only reported as unmeasured, not red. The
`pre-push` hook runs it on every push. What it cannot answer, the typecheck, the direct tests and the
integration tests, `pnpm test:changed` and `pnpm merge-check` answer. It scans tracked files, so a
fragment is measured once it is committed or staged.

Four contracts:

1. **CI parity** — every `- run:` and named step in `.github/workflows/ci.yml` is either run here or
   declared in `CI_COVERAGE` as covered by another root script. `--ci-parity` proves it and is itself
   a CI step, so the two cannot drift. It also proves the second half: every job in `ci-passed`'s
   `needs` is named in its result loop. `ci-passed` runs `if: always()`, so a job it needs but never
   asserts completes, is ignored, and cannot block a merge — `archmap` sat there while this repo
   called it the relations gate.

   **What parity cannot reach: a check with no step in this tree.** CodeQL runs from GitHub's
   default setup, so there is no workflow file for the parser to read and nothing here can run it.
   Measured on PR #586 (ISS-1153): every job in `ci.yml` passed, `ci-passed` was green, and the PR
   was still held — by a high-severity CodeQL alert on a test helper that `pnpm verify` had no way
   to mention. Each post-merge job prints under its own heading, which says they run after the
   merge (PR #814), read off which jobs `ci-passed` needs: one line per job, naming its platforms
   and what each step is locally, so a job that runs a gated step on another platform is listed
   too. `pnpm verify` names
   CodeQL under a heading of its own, `Nor these, which ci-passed does not gate either`, kept apart from the commands CI does run because `ci-passed` gates those and
   does not gate this — and as a line rather than a command, since it is not runnable locally. What
   would stop the merge is requiring CodeQL at the merge gate in its own right — a branch-protection
   setting adding that check to the repository's required status checks, which no diff in this
   repository can do. It would NOT make
   `ci-passed` reflect CodeQL: `ci-passed` reads only its own `needs`, and a default-setup job is
   not in this workflow's graph. The two would sit side by side, and a green aggregate would still
   not mean the merge is clear.
2. **Fail-closed** — each checker must emit a file count that this script can read, and a count of
   zero exits `2`, not `0`. A checker whose scope matched nothing reports "clean"; forwarding that as
   a pass is the failure mode this guards.
3. **Report everything** — no early exit. One fix cycle instead of six.
4. **Bounded width** — the checks run at a concurrency of 6 rather than all at once, overridable
   with `VERIFY_CONCURRENCY`. Why 6 and not more was measured, and the measurement lives at the
   thing it decided: the rationale on `verify.mjs:runAll`.

**The typecheck is `tc-changed`'s, and verify runs its consumers' half.** `merge-check` runs
`tc-changed` and then `verify`, so verify's own whole-package typecheck, checking core twice on every
dev merge, left it on 2026-10-10. Types are `tc-changed` inside `test:changed` and `merge-check`:
each touched package and each package importing one, under its `tsconfig.json` (the source) and its
`tsconfig.test.json` where it has one (source and tests), so a type error confined to a test file is
red before the merge (ISS-754, `lib/tc-check.mjs`). Both configs and not the test one alone, because
the test config takes in test-only global declarations a source file could lean on. A package
imports another by its manifest **or by a tsconfig `paths` entry into it**
(`lib/tc-check.mjs:workspacePackages`): `@forge/contracts` and web-v2 read `@forge/core/public` and
`@forge/core/admin-types` that way, with no manifest naming core, and a selection read off manifests
alone typechecked core by itself when that surface changed. Planted 2026-11-16: `bucketStart`
renamed on core's `AdminAdoptionBucket`, core's reader updated, went green there while web-v2's
adoption panel no longer compiled (ISS-1254). verify's `consumer types` check runs
`tc-changed --consumers`: only the packages importing what changed, the half of a shape change its
author's own package does not see, red naming the consumer's file. After `merge-check`'s own run it
reads the same incremental build info, about three seconds. `pnpm typecheck` and
`pnpm typecheck:test` run each config over a whole package, and CI's `core` and `web` jobs run both.
The web's `vite build` checks no types and runs no lint.

### One proposition per verdict

**A gate must distinguish "I ran and the code is wrong" from "I could not run", and a failure must
name which condition it represents.** They are answers to different questions — one is about the
repo, the other about the machine the gate is standing on — and a signal with no field for the
difference hands the reader the wrong one silently.

Five marks, each asserting exactly one thing:

| Mark | Means | Exit | Statement about |
|---|---|---|---|
| `ok` | ran, found nothing | 0 | the repo |
| `red` | ran, found violations | 1 | the repo |
| `FAIL` | ran, but its output could not be audited — no file count, or a count of zero | 2 | the repo |
| `n/a` | did not run: a declared prerequisite is absent. Names it and the command that installs it | 2 | this checkout |
| `skip` | did not run: not reproducible here, and the row names the ci.yml step that runs the same assertion | 0 | this checkout |

`skip` is the one mark that exits `0`, so it is the one an unrun gate can hide behind, and it is
fenced accordingly. A check may declare `skipIf` only alongside `coveredBy`, naming the ci.yml step
that runs the same assertion word for word; `assertEverySkipIsCovered` reads the workflow off disk
before any check spawns and exits `2` if the step is not there. The row then prints that step rather
than a generic sentence, so the reader is told what is standing in for the run.

That fence exists because the warrant was once only a comment. The runner's cargo gates carried a
`skipIf` matching a line the checker printed **exactly when there was a crate change and no cargo to
measure it** — so the one case worth catching was the one that went green. Measured 2026-09-18:
`pnpm verify` printed `skip` and exited `0` over six changed crate files, on the axis where every
platform defect of that week lived. `check-runner-gates.mjs` now exits `2` there, which is `n/a`;
a change touching no crate file still scopes to zero and exits `0` several lines earlier, so a
contributor with no Rust toolchain pays nothing for TypeScript work (ISS-1096).

`n/a` is not an amnesty. It exits `2` exactly as `FAIL` does, because an unrun gate is no evidence
and this script does not forward no-evidence as a pass — what changes is only the sentence a reader
gets. Prerequisites are declared per check as `needs:` and resolved against the **filesystem** by
`lib/prerequisite.mjs`, never against a tool's output text: a missing binary and a genuinely broken
import both print `Cannot find module`, and classifying by message would turn a real defect into
"could not run", which is this bug inverted and strictly worse because it goes green.

Preflight happens **before** the spawn. A checker run without its tool produces a sentence about its
own subject — `biome output in packages/core was not JSON`, `archmap: scope matched no files` — and
once that sentence exists nothing downstream can unsay it.

**A prerequisite is only as good as the thing it resolves.** Measured 2026-09-18: `deps` resolves
three `node_modules` directories, all three were present, and `archmap` still printed `scope matched
no files (.)` and exited 2 in 0.117s.
<!-- doc-citation: unchecked `bin/dependency-cruise.mjs` `bin/dependency-cruiser.mjs` — both are inside the dependency-cruiser package, not in this repo; the whole point of the sentence is that one of them stopped existing THERE. -->
dependency-cruiser 18.3.0 had renamed the CLI entry point
`bin/dependency-cruise.mjs` to `bin/dependency-cruiser.mjs`, and the vendored archmap walks
`node_modules` for the old name alone — so the package was installed, complete and runnable, and the
resolver was missing. `^18` in `packages/core/package.json` admitted 18.3.x, so every npm
dependency-group PR met it: #369, #394, #425 and #448 closed unmerged and #509 failed twice, each
told only that this repo's scope matched nothing. The root `package.json` now pins
dependency-cruiser to exactly 18.2.0 and `.github/dependabot.yml` ignores every newer version. Both
go when archmap releases its resolver fix (archmap ISS-10) and `archmap install --force` re-vendors
it (ISS-1354). The `archmap-resolver` prerequisite resolves the
entry point archmap actually spawns, and `check-archmap-ready.mjs` runs the same table in the CI job,
which runs the vendored binary directly rather than through `verify`. A directory is not a tool; name
the file the gate executes (ISS-1098).

That covers the class "archmap has no resolver to spawn". It does **not** cover "the resolver ran and
failed" — an unparseable report, a crash, a timeout, a missing tsConfig — because archmap discards
the provider's reason whenever another provider returns an empty-but-ok graph, which in a repo with
no `go.mod` is always. That half is archmap's, filed on that project, and no path on disk can stand
in for it.

Measured 2026-09-07 in a worktree with no `node_modules`: `pnpm verify` reported `FAIL R7 the
relations gate can resolve the graph it claims to cover` and `conformance: claims "hardened" and
does not meet it`. Both accuse the repo; both were false; `archmap` and `tsc` were not on disk.
Nine checks were affected, not the two the report named. Unlike contention this survives a serial
re-run identically, so it wears the exact signature a reader is told to trust as a real defect
(ISS-938).

The run ends on a tally — `19 passed · 2 did not run · 1 red` — because the marks alone left the
reader to total twenty-two rows by eye, and the line that actually gets read is the last one. `skip`
and `n/a` are counted as **did not run**, never folded into `passed`: that fold is the exact merge
the five marks exist to prevent (ISS-955). The marks and the tally live in `lib/verify-report.mjs`
so both have a runner — `verify.mjs` executes its whole run at import and nothing inside it can be
unit-tested.

### Modes

- (none) — the whole gate, every check
- `--ci-parity` — only the parity proof; cheap, zero-dep, no install needed

Exit codes: `0` clean, `1` violations, `2` a check could not run.

## conformance-status.mjs — declared level vs measured level

`.forge/conformance.json` declares a level per axis; this runs each axis's checker and fails when
the two disagree. Levels are shared across axes: `0` no checker · `1` measures but does not block ·
`2` baseline the old and block the new · `3` zero violations, no baseline.

It measures by **running** the checker, never by reading the manifest back. Every gate this repo has
lost was lost the same way — biome to 366 errors, `typecheck` to 84, the two length rules to 143 —
each of them described as gating something for the whole time it gated nothing. A written level is a
claim; this is the check that tests the claim.

Also fails when an axis is declared with no probe, or probed with no declaration, so neither half can
drift out of the other's sight.

**Both sides of a direction check are read out of git, never off disk.** `ratchetFault` in
`lib/baseline-ratchet.mjs` reads the declared baseline at the revision `baseRevision()` returns and
again at `HEAD` — so a
baseline file corrected in the working tree is invisible to it, and `pnpm verify` goes on reporting
the committed number until the fix is committed. The other checkers read the tree, which is why the
two can disagree inside one run: a checker can pass on a file the working tree has already
brought back under its number while this one still faults on the number `HEAD` holds. Commit the
baseline, then re-measure.

An axis whose probe is not on disk has **no measured level** — reported as `n/a`, compared against
nothing, and taking the script to exit `2`. Level `0` is not the answer there: `0` means "no checker
exists", a measured fact about the repo, and returning it for an absent binary reported three axes
as having lost their gates. `conformance-audit.mjs` draws the same line for `R7`, its one rule that
runs a tool: `n/a` rather than a rule this repo fails, and exit `2` before either profile verdict —
a `--` mark means the rule does not apply, `n/a` means it applies and was not answered.

## check-api-contracts.mjs — the published contracts are the code's

`packages/core/contracts/` holds the two artifacts a contract differ reads: `forge-api.openapi.json`
(OpenAPI 3.1) and `forge-mcp.tools.json` (`{name, description, inputSchema}` per tool, sorted by
name). `pnpm --filter @forge/core contracts:generate` writes both; this checker runs the same
generator into a scratch directory and compares bytes. Core serves both as committed, with no
credential, at `GET /api/openapi.json` and `GET /api/mcp-tools.json`
(`packages/core/src/api-contract/routes.ts:publishedContractRoutes`). Exit `0` equal · `1` drift or a refusal ·
`2` could not run.

**Every route and every MCP tool action names the permission it needs** (REQ-12 BC-20, ISS-824).
A route declares it where it is mounted (`packages/core/src/permissions/declared.ts:requiresOnParam`
and its siblings), a tool per action (`McpTool.permission`); the generator reads it into
`x-forge-permission` on the operation and on each action in `forge-mcp.tools.json`, and refuses, by
`METHOD /path` or `<tool>.<action>`, one that declares none. Both doors enforce that same declaration
before the handler (`packages/core/src/permissions/declared.ts:enforceDeclared`). There is no
exception list: an undeclared route, action or action-less tool stops the generator
(`packages/core/src/api-contract/declared-permission-field.ts`), and `runDeclaredTool` refuses a
call naming an action that declares none before its handler runs.

**Generated from the running app, not from a second description.** The generator imports `app`
from `packages/core/src/index.ts` and walks `app.routes`, which is what Hono itself dispatches on,
so a route is in the contract exactly when it is mounted — including the `/` and `/api` twins and
the feature-flagged ones at their shipped defaults. A route's inputs come off the validators it
holds: `packages/core/src/middleware/zod-validator.ts` is `@hono/zod-validator`'s middleware
unchanged, keeping the schema against the middleware it returned, and `packages/core/biome.json`
refuses importing the library anywhere else — a validator built past the wrapper would leave its
route looking unvalidated. The environment is replaced, not inherited, so a `FEATURE_*` variable in
the caller's shell cannot mount a different route set.

**What the contract does not say, it says it does not say.** Every operation carries one `default`
response whose description reads *Undeclared* — the same text everywhere, so a differ sees a response
being declared as the change it is. A route declares a success answer by mounting
`packages/core/src/middleware/declared-response.ts:declaredResponse` beside the handler that gives
it, naming its method, status and the credential it is given under; the generator writes it at exactly that route
(`packages/core/src/api-contract/declared-answers.ts:declaredAnswers`), its schema anyOf that body and
every other caller's, which stays undeclared. The feedback server key's read is the one declared
(ISS-1412). `x-forge-validated`
on each operation lists the request parts (`json`, `param`, `query`) a validator holds. A body no
zod schema can hold — multipart, raw bytes, a payload kept raw for its signature, the MCP transport's
JSON-RPC — is declared with `rawBody(contentType, description)` from the same module, and the
contract carries its media type and description and nothing else. A path parameter with no
validator is described as any string, which is what its handler accepts. `x-forge-input: none`
marks an operation that reads no input. A zod refinement is not JSON Schema: each `refine()` is
named under `x-forge-refinements` by the message it refuses with, and its predicate is not
described. `x-forge-auth` lists the gate middlewares the route runs before it answers, in order,
each defined under the document's `x-forge-auth-gates`; they are read off the gate itself
(`packages/core/src/middleware/declared-gate.ts`), so an empty list means no gate middleware, not
that no handler checks a credential of its own. A coerced date is described as a `date-time`
string, the convention zod uses for every coerced input.

**A read no validator declares is refused, so the gap cannot regrow.** The generator reads each
handler's own source and refuses `METHOD /path` when it reads a body (`c.req.json()`,
`parseBody()`, `arrayBuffer()`, `c.req.raw`, …) with no json validator and no `rawBody()`, a query
(`c.req.query()`, `new URL(c.req.url).searchParams`) with no query validator, or `c.req.valid(part)`
for a part nothing validates. A read inside a helper is not in the handler's text, so it also
refuses, by file and line, any `c.req.json()` or `c.req.query()` anywhere under
`packages/core/src` outside a test.

**A read closes its query, or is a priced amnesty** (ISS-753). `x-forge-query-closed` marks an
operation whose query validator refuses a key it does not take; a read that takes none holds
`noQuery` (`packages/core/src/middleware/zod-validator.ts`). The generator refuses `GET /path` when
its operation is not closed, unless `packages/core/src/api-contract/open-queries.ts:OPEN_QUERY_READS`
names it with its reason, what it trades and the condition that ends it; such an operation carries
the reason as `x-forge-query-open`. An entry naming a read that is closed or not mounted is refused
too, so the list cannot outlive its routes.

**A route the generator cannot describe is refused by name**: a wildcard or optional path segment,
two routes reaching one OpenAPI path, a `use()`/`all()` entry covering no route, a query validator
that is not an object, a param validator naming a param the path lacks, and any schema holding a
type JSON Schema cannot represent. Each is red here, naming `METHOD /path` and the reason.

**One generation per tree in CI.** Generating imports the whole app, about 14 s. With
`FORGE_API_CONTRACTS_DIR` set, this checker keeps the generator's result there stamped with a hash
of the base revision, `HEAD`, the working-tree diff and the untracked files, and a later run whose tree hashes the same
reads it instead of generating; any other stamp is regenerated over. The conformance job sets it on
this step and on `conformance-status`, whose probe runs this checker again.

Canonical form: keys sorted recursively, arrays kept in order, two-space JSON with a trailing
newline, paths sorted by code unit and methods in OpenAPI's order.

**A version that moves only when the contract does.** `info.version` in `forge-api.openapi.json`
and `version` in `forge-mcp.tools.json` are semver, never `package.json`'s version, which moves at
every release cut. The generator numbers each artifact after the one committed at the base
(`scripts/lib/contract-base.mjs:contractBase`): the merge-base with the branch this lands on, the
commit a push moved that branch from, or `HEAD` on its tip outside a push. Equal to the base with
both version fields set alike, it keeps the base's number; otherwise the differ an interface upload
is measured by classifies the change (`packages/core/src/ecosystem/contract/derive-version.ts:deriveVersion`),
and the rule an upload is held to (`packages/core/src/ecosystem/contract/naming.ts:proposeVersion`) names the bump: breaking a MAJOR, an
addition a MINOR, anything else a PATCH. A change measured unknown takes a MAJOR, since no differ
called it safe under a caret pin; a change no differ measured, a base number outside semver and a
base holding no contract are refused, exit `2`, never numbered.

**Never below what the registry holds.** `packages/core/contracts/registry-floor.json` names, per
artifact, the latest number the interface registry already holds, approved or not, and the commit
it was uploaded from. The registry refuses a number that does not come after its latest, and a
returned version keeps its number, so a stale proposed version is overtaken, never reused: the
number is at least the one the change since that commit owes (measured against the artifact at that
commit, as the registry measures the upload) and strictly after the floor even where nothing
changed. A number already a MAJOR past the floor stands without measuring. Raise an entry when the
registry holds a number these files never carried; that is the one change that moves a version
with no contract change, and the regenerated files must land in the same commit. A malformed entry,
or a commit that holds no such artifact here, is refused by name, exit `2`. oasdiff is fetched, sha256-checked,
into `packages/core/node_modules/.cache/oasdiff` the first time the API contract moves, unless
`OASDIFF_BIN` or the core image already names one. Because the base is the target's commit, two
branches that each move the contract both take the next number, and whichever lands second is red
here until it regenerates on top of the first: that conflict is the version doing its job.

Run locally where the work lands on another branch than `.forge/landing.json` declares, name it:
`GITHUB_BASE_REF=dev pnpm --filter @forge/core contracts:generate`.

### Adding a check

Append to `CHECKS` with a `scanned` regex matching that checker's own success line. Without one the
fail-closed contract cannot hold for it. If you add the step to CI too, add it to `CI_COVERAGE` in
the same commit — `--ci-parity` fails otherwise, which is the point.

## Level 1 is forbidden, and three rules say so rather than this paragraph

A check that runs, prints, and blocks nothing has no baseline to be held to, and every gate this
repo lost was at level 1 while documented as blocking. A check you cannot pass on the day you add it
is frozen at level 2 that same day — never merged at level 1 behind a comment promising cleanup.
`continue-on-error: true` is the same shape written in YAML.

**R8** fails on a CI step that cannot fail. **R9** fails on a biome rule left at a severity biome
exits 0 on, with no exception: nothing counts such a rule since the size ratchet was retired. **R10** fails on an axis that does not declare a
numeric level of at least 2 — including by omitting the key or quoting the digit. None of the three
is a number to read; each is a build that goes red.

## check-lockfile-transport.mjs — no dependency that only SSH can fetch

Not a gate and not an axis: it adds no job to `ci-passed` and nothing in `.forge/conformance.json`
names it. It is the one checker that runs **before** `pnpm install`, from
`.github/actions/setup-workspace`, because the thing it refuses is the thing that kills the install.

On 2026-09-14 a Dependabot pull request regenerated `pnpm-lock.yaml` and rewrote `forge-plugin`'s
resolution from `https://codeload.github.com/SidCorp-co/forge-plugin/tar.gz/<sha>` to
`git+https://git@github.com:SidCorp-co/forge-plugin.git#<sha>`. pnpm's git fetcher then ran
`git clone git@github.com:…`, which needs an SSH key no workflow here holds and which a
Dependabot-triggered workflow — denied every repository secret — could not be given. All six jobs
that reach the install through the composite died there with exit 128 before running a line of
their own work, `ci-passed` blocked the merge, and four dependency updates sat unmergeable for two
days because six unexplained reds read as a broken lockfile (ISS-1045).

pnpm is not the party that reaches for SSH: measured under 9.15.0 and 12.4.2, with SSH disabled,
the `github:owner/repo#sha` shorthand, a plain codeload tarball URL and a `git+https://` URL all
resolve to the same codeload tarball. The shorthand is gone from `packages/core/package.json` for
that reason — a URL is a string a second resolver cannot reinterpret, and the exact-commit pin now
lives in that URL's last path segment. **Bumping the pin means editing the sha at the end of the
URL**, not looking for a shorthand that is no longer there.

The rule is repository-wide rather than scoped to `forge-plugin`, and the price is stated rather
than discovered: CI here is never given an SSH key, so a dependency only SSH can fetch is one no job
here can install, and adding one has to be argued rather than merged. The refusal prints the https
form for a public repository pinned to a commit and does not claim every SSH dependency has a
credential-free equivalent — a genuinely private one does not.

`--ci-parity` asserts the placement, because the composite is `.github/workflows/ci.yml`'s blind
spot: the parity parser reads the workflow and never the action it calls, so deleting this step or
moving it below `pnpm install` would cost nothing and say nothing, while the `CHECKS` entry stayed
green on a clean lockfile. Both shapes now fail by name — measured by planting each one.

`scripts/lib/lockfile-transport.mjs` holds the classification; the CLI reads the tree and exits.
Exit `0` clean · `1` an entry resolves over SSH · `2` no lockfile, or a lockfile
holding no `resolution:` at all — an empty scope is refused rather than forwarded as a pass.

It reads the text line by line rather than parsing YAML, because it runs before anything is
installed and so has no YAML library to reach for. Two shapes are read: an `ssh://` scheme
anywhere, and the scp-style `user@host:path` — for any username and any host, since the offender
that started this was `git@github.com:` but `deploy@gitlab:team/x.git` is the same clone. Three
things keep a lockfile's own ordinary rows out of it, and each one is a row that would otherwise
stop every install in every job:

- `//` after the colon is a URL scheme, so `forge-plugin@https://codeload…` — the entry this change
  ships — reads as the URL it is and not as a host called `https`.
- the path has to carry a `/`, or every `pkg@1.2.3:` key line would read as a host and a path.
- a comment goes before the forms run, or a comment quoting the old remote is an offender. Only a
  `#` that follows whitespace: a git resolution's `…/repo.git#<sha>` is a fragment, not a comment.

A bracketed IPv6 literal is read as a host, since its own colons need their own branch; the brackets
admit dots for the embedded-IPv4 form `[::ffff:192.0.2.1]`.

Those three narrowings cost the general form two shapes — `@host:1234/path`, which it reads as a
port, and `host:repo.git` with no slash in the path at all. Both are read by a third form scoped to
a `repo:` field, which needs neither narrowing: pnpm writes that field for a `type: git` resolution
and nothing else, so its value is always a bare remote and never a URL carrying userinfo. The forms
together report both, and still leave `https://user@host:8080/path/pkg.tgz` alone.

Both real lockfiles this was measured against agree: 948 resolutions on `main` clean, and the four
offending lines on the Dependabot pull request that caused this named by package.

## check-hand-kept-inventories.mjs — a test reads the registry, never a copy of it

Parallel builders broke each other through a hand-kept list: a new route's inputs went red in a
test the builder never touched (ISS-1254). A list of route paths, MCP doors, timers, report queries,
outbox events, guides or core modules written in test code goes stale the day one is added, and
either fails a stranger or passes while covering less than it names. The registries are declared in
`.forge/conformance.json` `checkers["hand-kept-inventories"]` and read from their source (the
OpenAPI contract, `MCP_TOOL_NAMES`, `packages/core/src/timer-registry.ts`, the report-query descriptors,
`OUTBOX_EVENT_TYPES`, `GUIDE_SLUGS`, `modules.json`). An array literal in test code is refused
`HAND_KEPT_INVENTORY <file>:<line>` when `min` of its strings, and half of them, are one registry's
names. A classification a person decides stays a table keyed by those names that fails by name on a
new one (`packages/core/src/middleware/credential-inputs.fixture.ts`); a Record is not read. Allowances name a file and registry
with `why` and `endsWhen`, and one that covers no list is refused as stale.

## check-doc-citations.mjs — a document names what the tree holds

The row under *Every gate, six axes* says what a path citation is held to. ISS-2030 added the names
that carry no path. `docs/modules/issues/issue-lease.md` taught a field and a board column for two
months after the change that deleted both, with every path citation green, because a bare name was
nothing this check read.

- **Read** (`lib/doc-identifiers.mjs`): a code span that is one identifier, dotted or closed by `()`,
  holding a camelCase hump or an underscore, in every document the check scans but `changelog.d/`,
  whose entries say what a change removed.
- **Held**: the word stands in a tracked file that is neither a document nor a `.test.` file: a test
  spells the name that went to assert it went, as this check's own test does. A name only migrations hold counts
  where it is a function or trigger still standing after the last of them, or a refusal one raises.
  A table or column does not: the drizzle schema declares every one the database still has, so one
  only an old migration names was dropped.
- **Excused**: the same marker, naming the identifier, for the whole document: a library's own
  symbol, or a name the text itself says is gone.
- **Not seen**: a hyphenated or one-word name, a phrase of prose, a REST path, and a name the code
  keeps only in a comment.

## check-teaching-literals.mjs — what teaches an agent is not core source

The owner's direction (REQ-140, 2026-12-21): what teaches an AI changes without a core release, and
core keeps mechanism and safety bars. Guides, prompt layers, room and bot persona, conduct and
wording are knowledge or config; the written boundary is *What core holds* in
`docs/modules/guides/where-a-page-lives.md`. The check reads every non-test `.ts` file of
`packages/core/src` with TypeScript and counts a **teaching literal**: a string or template literal of
at least `minChars` characters that sits under a `teachingPaths` file or is the value of a declaration
named by `teachingNames`. Size is the floor because a short refusal is a contract message.

`.forge/teaching-literals.json` is the amnesty for what was still in core when the check landed
(58 files, 579,600 bytes on 2026-12-22): each file at its literal count and bytes. Cost: those texts
still need a core release to change, and a literal moved out must also lower its entry. It ends when
the baseline is empty.

- A file the baseline does not name, holding a teaching literal: `TEACHING_LITERAL_IN_CORE`.
- A named file past its entry: `TEACHING_LITERAL_GREW`.
- An entry above what the file holds: `TEACHING_BASELINE_STALE`. `node scripts/check-teaching-literals.mjs --lower`
  cuts every entry to what is held; it never adds a file and never raises a number, and `--seed`
  writes the first baseline only.

`fileBudgetBytes` (16384) is the stated per-session budget for one file's taught text. ISS-2026
measured the drive session's `issue-flow` guide at 62 KB, about 15k tokens, on 2026-12-21; the ten
files over the budget are printed on every run, each held at its baseline, so a reduction is read in
bytes before and after.

## check-root-dependencies.mjs — a root consumer reaches only what its manifest declares

`.npmrc` sets `node-linker=hoisted`, so every package any workspace manifest declares sits in the
root `node_modules`, and a file under `scripts/` or `.forge/` can import one the root never names
without anything failing. The census that found six such couplings (ISS-207 declared five; ISS-140
built this) was a procedure in a document; this is the check `pnpm verify` runs instead.

What it reads, from every tracked source file under `checkers.root-dependencies.scan` and every
`paths` target of a file under `pathMaps` (`.arch-tsconfig.json`):

- module specifiers — static and dynamic `import`, `export … from`, `require`, `require.resolve` —
  parsed with TypeScript, so an import written inside a string a test writes as a fixture is a
  string and not an import;
- a path into `node_modules/<package>`, as one literal or as `join`/`resolve` pieces;
- a bin: `node_modules/.bin/<bin>`, `pnpm exec <bin>`, `npx <bin>`, and a node loader flag's value.

Each package is tested against the nearest `package.json`'s declared names, never with
`require.resolve`: from a worktree under `.claude/worktrees/` node's upward walk reaches the parent
checkout's hoisted `node_modules` and resolves what this checkout never declared. A bin is matched
against the `bin` field of each package the manifest declares, read from that manifest's own
`node_modules`, which is why it needs an install.

**Allowances are priced.** `checkers.root-dependencies.allowed` names a consumer and a package or
bin with `why`, `$costs` and `endsWhen`; one missing a field exits 2, and one that covers no use is
refused as stale, so the list shrinks with its cause. Today it holds one: `.arch-tsconfig.json`
mapping `hono/*` into the root `node_modules`, where only hoisting puts core's copy.

**Bounds, printed rather than skipped:** a bin named through a variable
(`join(ROOT, 'node_modules', '.bin', engine)`) is listed as `not read` on every run. Shell files
(`.githooks/`, the archmap launcher) and `ci.yml` are not read; `ci.yml`'s root commands are held to
`CHECKS` by `--ci-parity`. A file git does not track is not read until it is added.

**Re-measuring hoisting itself** is a different question, and it has to be asked outside every
checkout: in a clone with no forge-core checkout above it, install once with the defaults and once
with `--config.node-linker=isolated --config.shamefully-hoist=false`, run `node scripts/verify.mjs`,
`pnpm build --force` and `pnpm exec turbo run test --force` after each (`--force`, or turbo's cache
replays the first linker's result), and compare which checks could not run. Measured 2026-09-27, the
isolated layout costs about 13 MB and five thousand directory entries more per worktree, not
gigabytes: a worktree's size is its runner binaries and web-v2's build output, since a worktree
under `.claude/worktrees/` builds the runner's intermediates into the checkout's own target
(`packages/runner/README.md`).

Exit `0` clean · `1` an undeclared use or a stale allowance, each named by file, line and package
· `2` it could not run (no manifest block, a malformed allowance, an unreadable map, no install
when a bin has to be matched).

## check-branch-name.sh

Two accepted schemes — `ISS-<seq>-<slug>` for the pipeline and `<type>/<slug>` for an external
contributor — plus three exempt names, `main`, `master` and `HEAD`, and one derived: the branch this
checkout's work lands on, read through `lib/base-branch.mjs`. Derived rather than listed because a
list here said `main` and would have refused a push of the base branch itself the day this
repository moved off it. With no `node` on `PATH` the three literal names still stand, which is the
exemption this script has always had.

## lib/base-branch.mjs — one answer to "which branch will this land on"

Every delta-scoped gate here needs a base revision, and until ISS-1304 each of them wrote
`origin/main` into its own source. A repository that moves its base off `main` breaks all of them
**silently**: a budget measured against the wrong merge-base reports a pass, and
`check-migration-order` hands back a `when` another branch has already spent.

`mergeTarget(root, env)` derives it from four sources, each **establishing** the target rather than
inferring it, and each named in the refusal. The first three are CI's own statement of the run; the
fourth is a file checked into this tree, so it reads the same on a laptop and on a GitHub runner —
unlike the per-project config a plugin keeps on one machine, which GitHub Actions never sees:

| | source | when it answers |
|---|---|---|
| 1 | `$GITHUB_BASE_REF` | a `pull_request` run: the base of the pull request being built |
| 2 | `$GITHUB_REF` naming a branch on a `push` or `schedule` event | a push: the branch that took the commit; a schedule: the branch whose head it checked out |
| 3 | `inputs.base` in the `$GITHUB_EVENT_PATH` payload | a `workflow_dispatch` run: the branch its dispatcher said the work lands on |
| 4 | `base` in `.forge/landing.json` | everywhere else: the branch this repository declares that work lands on (`dev` here) |

Row 3 exists because `$GITHUB_REF` on a dispatch is the branch being run, not where it lands, and
`actions/checkout` records no `origin/HEAD`: run 36764719955 dispatched a branch and
`check-migration-order` exited 2 there, and the nightly `schedule` run would have too without row 2.
A dispatch naming no `base` is refused by name and reads no row after it — the declaration names
where work lands by default, which is not where every dispatched branch lands.

The ref and not `$GITHUB_REF_NAME` in row 2, because a tag push is a push event and carries a ref
name too — `runner-release.yml` fires on one.
<!-- doc-citation: unchecked `refs/heads/` — a git ref namespace, not a path in this tree. -->
What says a branch took the commit is the `refs/heads/` prefix, and row 2 requires it.

**Nothing reads `origin/HEAD`.** It names the remote's default branch — `main` for SidCorp-co/forge,
the gated production branch — and work lands on `dev`. A row reading it measured every local gate
against `main` the moment `git remote set-head origin -a` refreshed the record to match the remote
(forge-dev, 2026-10-31; `lib/base-branch.test.mjs` plants exactly that). A missing declaration is
refused naming `GITHUB_BASE_REF=<branch>` and the file; a declaration present but malformed —
not `{ "base": "<branch>" }` — is refused naming the file and what it holds, never read past.

**Nothing falls back to `main`.** `baseRef(root)` then resolves the branch to `origin/<b>`,
`refs/remotes/origin/<b>` or `<b>`, and refuses naming all three rather than measuring against a
branch this change does not derive from. For a local run aimed at another base than the declared
one, `GITHUB_BASE_REF=<branch>` in front of the command scopes it; CI needs nothing, having row 1.

**A landing already on its base** is the one case where the target's tip cannot be the scope: on a
push to `dev` that tip IS the landing, so its merge-base with `HEAD` is `HEAD` and every delta-scoped
gate measured nothing — dev push run 37967422844 landed ten runner files and `check-runner-gates`
reported 0 crate files, and run 37955058837 landed migration 0480 and `check-migration-order` reported
0 landing (ISS-472 round 3). `FORGE_LANDED_SINCE=<sha>` names the commit the landing was made on:
`baseRef` then answers that commit as the ref, with `landedSince` set, so the merge-base is the
landing's base and each gate measures `<sha>..HEAD`. It is not a fifth source — the branch still comes
from the four rows above — and a value that names no commit, or one `HEAD` does not contain, is refused
naming the variable. `merge-check --since` sets it for the `pnpm verify` it runs and for nothing else;
`lib/landed-scope.test.mjs` runs that shape over a fixture standing on dev's tip.

`branchSetFaults(ciYamlText, target)` is the other half, and `conformance-audit` R11 runs it: a
workflow trigger cannot read a variable, so the branches CI gates are written three times over —
the push trigger, the pull-request trigger, and the step deciding a tree a pull request already
proved. The three must name one set, and the merge target must be in it.

## check-migration-order.mjs — a migration is ordered against the set, not against `main`

A journal read alone proves only that its head `when` clears the maximum in that same file. Every
branch passes that alone, while the SET of open branches — the thing that actually has to be
applicable — is measured by nothing else.

<!-- doc-citation: unchecked `drizzle-orm/pg-core/dialect.js` — a file inside the drizzle-orm dependency, not this tree. -->
Drizzle's migrator reads the single highest `created_at` in `drizzle.__drizzle_migrations` once and
then applies only entries whose `when` exceeds it
(`drizzle-orm/pg-core/dialect.js`, the `Number(lastDbMigration.created_at) < migration.folderMillis`
arm). An entry below that mark is not reordered — it is skipped, silently, for ever. ISS-807 is what
that looks like afterwards: the container served new code against an old schema and the symptom was
a live 500 on `GET /me/attention` for every signed-in user.

**What it asserts, exactly one proposition:** the migrations THIS tree adds to its merge target can be
applied in some order of whole-branch merges alongside every open branch's live ones. Five refusals,
each naming the branches, the tags and the numbers:

| rule | what it catches |
|---|---|
| `below-floor` | a `when` of ours at or under the merge target's highest — the entry drizzle will skip |
| `duplicate-when` | two branches on one number; whichever merges second is skipped |
| `duplicate-idx` | two branches claiming one migration index |
| `inverted` | an index above a sibling's whose `when` is below it, so the merged journal is not monotonic |
| `interleaved` | `when` ranges that straddle — a branch merges whole, so no order applies both |

`interleaved` is the one no per-entry rule finds. Branch A holding 289 and 291 while B holds 290 has
every entry distinct and every index ascending with its `when`, and is still unorderable: whichever
lands first raises the high-water past the other's remainder.

**A branch cut from another carries its migration, not a second one.** Where two branches hold the
same tag at the same index and `when` (`lib/migration-order.mjs:sameEntry`), that is one migration
landing with whichever branch merges first; the other then reads it as already landed. No rule fires
on that pair, and `interleaved` measures only what each branch adds of its own. What a stacked
branch adds still meets every rule. Born when release-page-web, cut from release-page, held its 0478
and the check read it as a `when` spent twice (`scripts/lib/migration-order.test.mjs`).

**The unit is the branch.** A sibling already at or below the floor is STRANDED — it cannot land in
any order until it renumbers — so it is reported on its own and counted against nobody. Refusing
this tree for it would be refusing a branch for damage it cannot repair. Our own below-floor entries
are never filtered that way: that entry is the subject.

**Two OTHER branches that clash cost the claim, not the exit.** The five rules also run over every
pair of live siblings. Pairwise compatibility with this tree is not the whole-set proposition — a
tree at 292 conflicts with neither A={289,291} nor B={290} while A and B cannot both land — so a
run that printed a merge order there would be naming an order nobody can execute. Such a pair is
named, no order is printed, and this tree's own exit is unchanged, because it is not the tree that
can repair them.

**On CI the checkout is detached** on `refs/pull/N/merge`, where `git rev-parse --abbrev-ref HEAD`
answers `HEAD`. Three readings say "this is us" and a ref matching any is not a sibling: the name
HEAD is on, `GITHUB_HEAD_REF`, and any ref this tree already contains. Without them the PR's own
branch is read as a sibling holding every one of its migrations, and every migration-bearing PR is
refused against itself. The floor is re-read after the check's own fetch for the same reason in
reverse: a cached base branch is a floor the remote has already left behind.

**Exit codes.** 0 applicable · 1 a refusal · 2 could not run. A tree that adds no migration exits 0
without touching the remote and says so, which is a proposition proved from local data rather than a
failure to reach anything. A tree that IS the merge target reads the set for the stranded report
alone and exits 0 whatever it finds, because a branch that has landed is not the tree that can
repair anybody's numbers. **A tree landing a
migration that cannot enumerate the open branches is exit 2**, naming the migrations — a check that
cannot see the set has proved nothing, and a pass there would be the silent substitution the whole
gate is about.

**A branch git cannot read is an unknown, and an unknown is not an absence.** A branch carrying no
journal carries no migration and is nothing to order against, so it is passed over — but that
absence is established POSITIVELY, by listing the ref's tree. Probing the path with `git cat-file
-e` instead answers non-zero for "not in this tree" and for "git could not inspect the object"
alike, and reading that one number as absence drops the branch from the measured set and exits 0 on
a merge order derived from what was left. A tree that will not list, and a journal that lists and
will not read, are each exit 2 naming the ref. The reds for it are planted against the object store
rather than the parser, because the parser is a different failure with the same exit code.

### What it cannot catch

Two, and they are the same shape: the check runs before the merge, and the merge decides.

- **A merge taken out of the derived order.** Landing a higher branch first is permitted — refusing
  it would let one abandoned branch block every other. The cost is a renumber, not a loss: the
  branch behind it goes `below-floor` on its next run rather than losing its migration on deploy,
  and both sides are told — the lander is shown who it will strand, `main`'s own run after the merge
  names who was stranded.
- **A stale green carried through by a branch that never re-ran.** The refusal above only reaches
  the stranded branch when that branch runs the check again before merging.
  Branch protection's `strict: true` forced exactly that run, and PR #814 has the owner turn it
  off; the live ruleset is not readable from a checkout or from the Forge GitHub App's verbs, so
  which one holds is not verified here. With `strict` off that one path reaches the loss again, and
  `main`'s advisory is what still speaks.

Neither is reachable by a branch-time check, which is why they are written here rather than left to
be discovered. The rule it replaces was a CLAUDE.md instruction to a person — *read every unmerged
sibling's journal immediately before the landing push* — which could not hold: it was checked at a
moment a sibling could invalidate a minute later, and it scaled as N².

## check-release-record.mjs — the record of what shipped may not lose entries

`CHANGELOG.md` is the external record of what shipped, and until 2026-08-28 nothing owned it.
Commit `3df9a8e9` removed **1,034 lines, added 0** — the whole `[Unreleased]` block, every released
version section and the style header — inside a commit about closing 94 dangling docs pointers whose
message never named the file. Twelve gates ran on it and every one passed.

The record is two places: `CHANGELOG.md`, which holds released version sections only, and
`changelog.d/`, which holds each unreleased entry as a file of its own,
`changelog.d/<name>.<section>.md` — the name the branch or issue that writes it, the section one of
`added`, `changed`, `fixed`, `removed`, `security`. `scripts/cut-release.sh` folds the fragments into
the new version section through `lib/assemble-release.mjs` and deletes them in the commit that ships:
the release commit, or, where the branch moved while the cut ran, the merge onto it, which
folds every fragment the moved head carries — landed meanwhile, edited or deleted since the cut —
into the same version. A commit about to ship that still carries a path under `changelog.d/` but its
README, or a fragment the fold refuses, stops the cut `RELEASE_FRAGMENT_UNFOLDED`, naming each, with
nothing pushed (ISS-578).
An entry may close with one line `tour: <id>`, folded as an invisible `<!-- tour: <id> -->`, though
nothing reads it any more, since What's new shows the release the instance serves (REQ-40) and not
this record. A week's digest fragment (`digest-<year>-w<nn>.digest.md`) is refused `fragment-shape`
like any other section the list does not name: nothing has read one since ISS-492, and the `### Digest`
sections already released stay in `CHANGELOG.md` as history.

**Why fragments.** While unreleased entries were lines under `## [Unreleased]`, a release inserting
its version heading under that line and a branch appending an entry below it edited neighbouring
lines of one file. Git's merge then either conflicted or put the branch's entry into the section the
release had just cut — every release from dev.56 to dev.62, six hand repairs in a day, and one run
skipped its entry because the file was held by another tree.

<!-- doc-citation: unchecked `newsfragments/` `.changes/unreleased/` `.changeset/` — the fragment directories of towncrier, changie and changesets, in their own repositories -->
One change, one file at a path no other branch writes, is the shape towncrier (`newsfragments/`), changie (`.changes/unreleased/`) and
changesets (`.changeset/`) all settled on; none of them was taken because the release writer was a
dozen lines of the same job and this gate is the larger part, which none of them carries.

Rules:

| | Fails when |
|---|---|
| `unreleased-in-record` | `CHANGELOG.md` carries a `## [Unreleased]` heading — a writer following the guidance fragments replaced. Each entry under it is named with the fragment path to move it to |
| `entry-outside-a-fragment` | an entry this change adds sits in a version section the base revision already held, and is not a correction of a published entry — the merge that slid a branch's entry under a release. A version section new at HEAD is a release, or several in a promotion, and passes |
| `fragment-shape` | a file under `changelog.d/` is not named `<name>.<section>.md`, is empty, holds a heading, a list marker or a second paragraph, or does not open with a bold lead; its section is not one of `added`, `changed`, `fixed`, `removed`, `security` (a `.digest.md` included) |
| `structure` | one release section carries the same `###` heading twice, or an entry this change adds is followed by prose a blank line cut off from its bullet |
| `no-silent-loss` | an entry present at the base revision is absent at HEAD, is not an edit of one that is present, and nothing declares the removal |
| `entry-budget` | an entry this change adds runs over `ENTRY_WORD_BUDGET` words, or one it corrects runs over the larger of that budget and what the entry already held. The refusal names each entry with the ceiling actually applied to it and whether it paired as a correction, because an inherited ceiling advertised to an entry that did not inherit one reads as a rule the checker is not following |

Entries are compared as a **set of whitespace-normalised texts, position-independent**, across
both places: every bullet in `CHANGELOG.md` and every fragment. That is what lets a release move an
entry from `changelog.d/` into a version section without losing one, and why deleting a fragment
nothing released is a loss like any other; a positional comparison would turn the next release red. Normalising whitespace is what stops a hard-wrap reflow reading as
30 deletions.

### A correction is an edit, not a deletion and a new entry

Until ISS-1145 an entry was kept by the byte identity of its whole normalised text, so changing one
word inside a 172-word entry was one removal plus one 172-word addition — `no-silent-loss` and
`entry-budget` refusing the same bytes in opposite directions, with an amnesty for one and none for
the other. No published entry could be corrected at all, which is what held `main` red on the `docs`
job: `CHANGELOG.md` linked `docs/flows/issue-work.html`, a directory `c74d9b3f7` deleted, and the
only edit that would fix it was the one edit the gate refused.

`matchEdges` in `lib/entry-correction.mjs` matches each removed entry to at most one added entry.
**Two entries are the same entry when more than half the words of the longer one survive into the
other in order, AND the change moved at most `CORRECTION_SPAN` words each way** — at most that many
of the published entry's words gone, at most that many new ones standing where they were. A paired
entry is neither a loss nor an addition, and it answers to the larger of the budget and what the
entry it replaces held, so a correction never buys words. A wider change is a withdrawal and a new
entry however much of the wording it carries over: it pays the budget as a new entry and its removal
still needs the amnesty row.

**The share alone was not enough, and no share is.** ISS-1145's first round shipped the share by
itself, and a review of the merged head found the hole from the other side: the share of a long
entry that survives is buyable with background prose. A 120-word entry holding 61 words of
background beside a 59-word claim scores 61/120 with that whole claim replaced by an unrelated one
— the removal reads as a correction, the replacement inherits the 120-word ceiling, and the record
is rewritten under a green gate. Raising the share moves the ratio and nothing else, because an
entry padded to any ratio has the remainder free. An absolute span cannot be padded into.

Both bounds are measured on this record rather than picked. The share: 14,270 sampled pairs of
DIFFERENT entries peak at 0.250, while the corrections `.forge/changelog-amnesty.json` already
declares run 0.469 to 0.996. The span: over every commit that has touched `CHANGELOG.md`, the widest
change that is plainly still the same entry moved 9 words in and 16 out (`226ddf039`), and the
narrowest that is plainly a different claim moved 52 in and 54 out (`021b26c2a`) — which clears the
share at 0.578, so the adversarial shape is already in this repo's own record and the span is what
refuses it. `CORRECTION_SPAN` is 16.

**The allocation takes the most pairs, not the likeliest one.** Sorting candidates by similarity and
taking each irrevocably lets two genuine corrections in one change refuse each other: where a removed
entry's best match is also the only match another removed entry has, the greedy answer reports one
entry lost and the other over budget while a pairing satisfying both exists. `bestMatching` grows the
matching along augmenting paths, so a pair already held is given up to buy two, and similarity only
breaks ties between pairings of the same size.

### Prose a blank line orphaned is named, not dropped

A blank line ends an entry, so a bullet's second paragraph belongs to no bullet: `parseRecord` drops
it, and neither the loss rule nor the budget can see it. That
was tolerable while every entry was compared by byte identity, and it stopped being tolerable the
moment corrections paired: a published 50-word bullet split after word 40 by a blank line leaves a
40-word bullet that pairs with what it truncated, inherits its ceiling, and passes green — where the
same edit before ISS-1145 raised `no-silent-loss`. Ten published words leave the record and the gate
reports nothing, which is the silent substitution CLAUDE.md refuses, made by the gate that exists to
catch it.

So an entry the change ADDS that carries orphaned prose is refused under `structure`, before the
pairing runs, and it is excluded from the pairing: the truncation is named as a truncation rather
than forgiven as a trim. The refusal says how to join the prose back — an indented continuation with
no blank line — or to give it a bullet of its own.

**Only prose this change added.** The published record carries 1,718 such lines under 2-space
indents, inherited from before anything bounded the file, and refusing those would turn every change
red on bytes nobody in it wrote — the opposite of the rule's own promise that nothing already
published turns it red. Prose already orphaned at the base revision is therefore grandfathered, so
an entry may still be corrected with its paragraphs left as they are, which is what ISS-1112's
citation sweep needs.

**The exemption is an edge the pairing runs over, and the pairing stays one-to-one.** Three readings
of "already published" were tried and two of them were holes, so the shape is worth stating in full:

| Read as | Hole |
|---|---|
| a set of every orphaned text in the record | transferable — an unrelated published bullet whose paragraph holds the same words exempts a fresh truncation elsewhere, and a change can arrange that |
| a test applied to the pairing once it is chosen | the matching maximises pairs and then similarity and knows nothing of paragraphs, so two corrections whose CROSS pairing scores higher are each handed the other's predecessor, both refused, and the valid pairing is unreachable once they are excluded |
| any predecessor the rule admits, asked of the edges | pairwise feasibility is not a joint assignment: two added entries both borrow the one predecessor's paragraph, the matching pairs one, and the other is a brand-new unpaired entry whose prose is dropped in silence |

What holds is the third question asked of the *assignment* rather than of edge existence.
`correctionEdges` is split out of `matchEdges`, an edge from an orphan-carrying added entry survives
only where that removed entry already carried exactly that prose, and the matching is run over what
is left. An orphan-carrying entry the matching does not pair is refused — so one predecessor exempts
one correction, which is the same one-to-one rule corrections already answer to. What is NOT covered: prose orphaned under a `###` heading with no
bullet above it at all — the record holds none, and there is no entry to attach it to.

**What the pairing does not claim.** A change inside the span can still reverse what an entry says —
one word can — and no rule that counts words can tell that from a typo fix. The gate bounds how much
of the published record one change may replace without declaring it; the meaning of a narrow edit is
the diff review's, which sees it as two lines.

Base revision comes from `baseRevision()` in `lib/baseline-ratchet.mjs`, which returns the revision,
the rung it came from and a refusal, and is the only form the base is handed out in — so no reader
holds the revision without the reason it is missing. The rungs: the merge-base with the merge target
`lib/base-branch.mjs` derives; where that is `HEAD` itself, on a push to the branch, the payload's
`before`, so a push of several commits is judged as one change rather than by its last commit; and
`HEAD~1` only for a local checkout standing on its target's tip and for the push that creates its
branch. A target that cannot be derived, names no ref here or shares no history with `HEAD`, and a
push whose `before` cannot be read or is not an ancestor, are refused by name rather than shortened
to `HEAD~1`, which would judge one commit of many and say nothing. **No base revision is exit 2**,
which is why `lang-check` carries `fetch-depth: 0`. The checker prints the revision it judged against
and which rung gave it, and `conformance-status.mjs` prints the same refusal.

### Removing an entry is legal, and it is declared

`.forge/changelog-amnesty.json` holds one `{entry, reason}` per removal, the entry verbatim and the
reason non-empty. It is the ledger of every entry that LEFT the record — a removal is fine, a
removal nobody can see is not. Its rows written before ISS-1145 are mostly corrections rather than
removals, because a correction was the only shape the gate could not tell from one. It is not a bulk
baseline and there is no `--update-baseline` — a public record is edited one line at a time or not
at all, and `entry-budget` has no amnesty at all.

```bash
node scripts/check-release-record.mjs      # 0 the record holds · 1 it was broken · 2 could not run
```

The verdict half is in `lib/release-record.mjs`, the fragment shape in `lib/changelog-fragments.mjs`
and the correction pairing in `lib/entry-correction.mjs`, so each can be tested without a git tree;
the CLI reads git and exits.

## merge-check.mjs and test-changed.mjs — the direct tests of a change

REQ-36 BC-7, BC-9, BC-15 and BC-17, as Issue to release r20 draws `rule-merge`. One selection,
`lib/direct-tests.mjs`, serves both: a test is **direct** for a touched file when it is that file,
when one of its own import specifiers resolves to it (relative, or through its package's tsconfig
`paths`; `vi.mock` counts), when one of its own `import.meta.glob` patterns matches it (vite expands
the glob into imports of the test; `*`, `**`, `{a,b}` and `!` are read, so a glob gathering fixtures
belongs in the test, not in a module it imports), or when it declares the file in a comment line of
its own, `// @direct-test-of <path>` (a trailing `/` covers a directory). Nothing goes further: no import
graph, and no share of a suite that turns a selection into the suite: the selection of a set of
touched files is the union of each file's own, at any count (`lib/direct-tests.test.mjs`). A touched
code file no test reaches is printed, never covered by running more. Every package is in it: core's unit and
integration tests, web-v2, contracts, observability and `scripts/` each under the vitest config
that collects them, and the runner by crate — the touched module's own tests, inline and in its
tests file beside it (a module named `tests` or ending `_tests`), read from `cargo test -- --list`
and run `--exact`, and a touched integration test file under a crate's tests directory as
`--test <name>`.

**A high-impact path widens the developer's run to its integration tests** (ISS-1061). `pnpm
test:changed` runs the direct core integration tests only under `--integration`, except where the
change touches a path `.forge/high-impact-paths.json` lists: the Drizzle migrations and schema, the
permissions and token fences, the issue machine and its transition guards, and the core modules
enforcing each rule `packages/contracts/src/gate-profiles.ts:KERNEL_RULES` names. There it runs them
with no flag and prints each touched path, the pattern it matched and that entry's reason; a change
touching none selects as before. It widens WHICH collections run, never which tests a collection
selects. Each entry is `{ "pattern", "reason" }`, repo-relative with `*` and `**`
(`lib/high-impact-paths.mjs`), and the run stops, exit 2, on a list that is missing
(`HIGH_IMPACT_LIST_MISSING`), malformed (`HIGH_IMPACT_LIST_MALFORMED`, `HIGH_IMPACT_ENTRY_MALFORMED`),
holds an entry with no reason (`HIGH_IMPACT_REASON_MISSING`) or one no tracked file matches
(`HIGH_IMPACT_ENTRY_STALE`): a stale entry widens nothing and says nothing. A module that moves takes
its entry with it. `pnpm merge-check` selects every direct integration test on the full lane, and on every
lane holds the list to the tree HEAD tracks before anything runs: a refused list is exit 1 by the same
names (`lib/merge-check.mjs:highImpactVerdict`), a sound one a single line.

**A red integration test is rerun before it refuses** (ISS-1120). Each file that went red in a
`pnpm merge-check` integration run (vitest's JSON report names it) runs once more at the head, and
where it stays red, once at the merge base, in a detached worktree under the repository's
`.claude/worktrees/`, installed and built there and removed after (`lib/merge-check-reruns.mjs:rerunReds`).
Only the red files rerun, never the selection. Red at the base too is `base-red`, green on the rerun
`flaky`: neither refuses the change, and the report's `reruns` names each apart with both runs, which
core records as a passing check carrying `base-red` and `flaky` fields
(`packages/core/src/issues/merge-check-rules.ts:checkRefusal`). Green at the base, absent there, or a
base that cannot install or build is `branch-red`, refused `MERGE_CHECK_RED` as before; a run whose
report names no red file stays the change's red.

**The declaration is how a miss widens.** A test that reaches its subject by URL, by table name or by
reading a file reaches it by no import, so the merge check cannot see it. When the whole suite goes
red and the bisect names a merge whose merge check passed (`rule-suite`), the fix declares the path
on the test that caught it; that change kind selects it from then on. A test that reads a file
outside its package by a path it spells is refused undeclared before that, by `check-outside-reads`. The selection grows, the suite
size at a merge does not.

**A landing runs the suite once** (ISS-2093). The merge check in CI (`GITHUB_ACTIONS=true`) runs the
tests it selects; the same command run by a landing builder does not repeat them. On the full lane
`lib/ci-evidence.mjs:readCiEvidence` reads the latest decided `ci-passed` on HEAD before anything
runs: none, one still running, or a commit GitHub does not hold is refused `CI_EVIDENCE_ABSENT`
(exit 2, naming how to start one), a red one `CI_EVIDENCE_RED` (exit 1), and a read `gh` could not
make `CI_EVIDENCE_UNREADABLE` (exit 2). Under a green one `takeFromCi` records each selected
collection as a check naming the job that ran it: CI's own `merge-check` job, which covers every
package, or the collection's `ciJob`. A job that was skipped tested nothing, so its collection runs
here. `core-integration`, which `ci-passed` does not wait for, is a pass only where it succeeded; started and not
green, its check is `none` and says how the job stands, never a pass and never a second run. The
typecheck, the kept probes and `pnpm verify` run here. The fast lane runs its own tests (REQ-39
BC-7). `lib/ci-evidence.test.mjs` holds all of it.

**A directory declaration may be narrowed for the developer's run, never for the merge.** A test that
reads a whole tree by path declares the tree, and every change under it then selects the test. Where
only some files can change its answer, `// @direct-test-when <regex>` lines beside the declaration
say which: `pnpm test:changed` (`runDirectTests` with `narrow`) reads each touched file under a
directory the test declares and selects the test only when the file's text matches one line (each
compiled with `m`; a line that is no regex, or one on a test declaring nothing, is refused naming its
test and line). A file declared by its exact path, a file the test imports, and a file that cannot be
read select as before, and the run prints each test it left out. `pnpm merge-check` passes no
reader, so before a merge every declaration selects as written; core's `core` job runs the whole unit
collection on `main`, and the whole suite runs nightly and on a release cut.
`packages/core/src/middleware/credential-doors.test.ts` (a TypeScript program over all of core's src,
two minutes) and `packages/core/src/lib/reason-caps.test.ts` carry the lines (ISS-769);
`lib/direct-test-when.test.mjs` runs their own lines over planted files.

**What was selected is what ran.** `lib/direct-test-run.mjs:runDirectTests` runs each collection's
selected files and each crate's selected tests, and then holds the selection against the checks it
made: a selected test file, runner module or test target no check reached is a red check of its
scope, `DIRECT_TESTS_NOT_RUN`, naming the files. "No test file is direct for any touched file" is
said only where nothing was selected. Vitest is never handed a collection with no file, which would
run the whole collection. `lib/direct-test-run.test.mjs` drives the run layer over a fixture
repository with its commands recorded, and holds both entrypoints to starting no test runner of
their own.

**Tests run against the packages as their source stands.** `@forge/contracts` and
`@forge/observability` export only their dist, and core's vitest configs alias neither, so a core
test loads whatever was last built: after a rebase onto a base that changed either, an old build, and
a red (ERR_MODULE_NOT_FOUND, a registry mismatch) the change never caused. Each collection declares
the packages it loads built (`lib/direct-tests.mjs:VITEST_COLLECTIONS` `builds`; web-v2 aliases them
to source). Before any selected test runs, `lib/package-builds.mjs` rebuilds each one with its own
`pnpm --filter <name> run build` and holds its dist to its source — every source module of the package emitted and
none older than its source. A build that fails or leaves its dist short is refused
`PACKAGE_BUILD_STALE`, naming the package, its dist, the first file that does not match, the
collections that load it and the command; no test runs, and both entrypoints exit 2 (ISS-587).
A rebuild never takes dist away from a reader: contracts' and observability's builds each emit into
a staging directory inside dist and rename each file over its old one
(`packages/contracts/scripts/publish-dist.mjs:emitAndPublish`, which
`packages/observability/scripts/build.mjs` imports), so a test importing either while another run rebuilds it reads each
module whole, old or new. Contracts' build removed dist first, and one builder's tests failed
mid-import while another rebuilt (ISS-1254); observability's emitted in place over its dist, where a
reader could catch a module half-written. `lib/contracts-dist-publish.test.mjs` reads every module
in a second process through 15 rebuilds and holds the old shape to going red under the same reader. `contracts:generate` writes
each artifact beside itself and renames it into place the same way.
`pnpm verify` loads the same two builds (`VERIFY_LOADS_BUILT`), so the merge check rebuilds whichever
of them its tests did not before verify starts, refused the same way: a change selecting no core test
otherwise sent verify to a missing dist (ISS-679). A checkout pnpm never installed — no
`node_modules/.modules.yaml` — is refused `NOT_INSTALLED` by both entrypoints before anything runs,
exit 2: Node would find a parent checkout's install, never this lockfile's.
`lib/package-builds.test.mjs` drives it over a rebased fixture workspace and holds core's collections
and verify's declaration to every workspace dependency of core that exports only dist.

| Command | When | What it runs | Exit |
|---|---|---|---|
| `pnpm test:changed [--integration] [--report <path>]` | before a push | `tc-changed`'s typecheck (and `cargo check` when the runner is touched), verify's `archmap check` over each touched code file (the whole tree where `.arch.json`, its baseline, `.arch-tsconfig.json` or `.forge/archmap/` is touched; `lib/direct-test-run.mjs:runArchmap`), verify's form-axis lints — core, web and scripts — each its own command over the touched files under its directories (`lib/direct-test-run.mjs:runFormLints`), verify's `check-release-record` where `CHANGELOG.md`, a `changelog.d/` fragment or the amnesty file is touched (`lib/direct-test-run.mjs:runReleaseRecord`), each lint or record check reading nothing touched reported `none`, the direct tests of what changed against the merge-base with the target, committed or not, and the direct core integration tests under `--integration` or where a touched path is in `.forge/high-impact-paths.json`, each timed; writes the checks' report | 0 · 1 a check red · 2 could not run, archmap's or a lint's prerequisites absent, or the high-impact list refused |
| `GITHUB_BASE_REF=dev pnpm merge-check --probes <file>` | before landing on dev (`--probes none` in `ci.yml`'s `merge-check` job, which names no issue; a batch names each issue it lands, `--probes <issue id>=<file>` once per issue, and its one report carries each issue's probes and standing under its id in `issues`, recorded on each, while core refuses `MERGE_CHECK_ISSUE_NOT_COVERED` an issue it does not name: `lib/merge-probes-batch.mjs`, `packages/core/src/issues/merge-check-batch.ts:reportForIssue`, ISS-1294) | refuses a full-lane run naming neither; fetches the base, refuses `MERGE_BEHIND_BASE` unless HEAD holds its tip and a dirty checkout by name; then the typecheck, the direct tests and the direct core integration tests, taken from `ci-passed` on HEAD outside CI (`CI_EVIDENCE_*` without a green one, ISS-2093), the kept probe of each criterion the change claims, from the issue's criteria read `<file>` (`lib/merge-probes.mjs`; a criterion standing on a pass, short or fail at a commit the base carries, or skipped, owes none, and a fail standing so is printed and recorded as a standing fail, never rewritten (ISS-606); `--probe-origin <url>` names a build of the change for them), and `pnpm verify`, each timed; refuses `MERGE_PROBE_MISSING` and `MERGE_PROBE_RED` by name; writes the report, which on either lane carries the change's `patchId` (`git diff --binary <base> <head> \| git patch-id --stable`) — core records it and matches a feedback reporter's Fixed / Not fixed to it (REQ-41 BC-20). **Priced amnesty (REQ-41 BC-20):** a full-lane report from a checkout whose script predates patch ids is still taken, recorded `patch-id: absent (script predates patch ids)`, and answered with a `warnings` entry naming `PATCH_ID_ABSENT`. Traded: a full-lane fix landed from an old checkout cannot close a reporter's confirm. Cost: one extra ask of the reporter. Ends when no open dev branch's merge-base predates this merge — check on 2026-10-23, then make `patchId` required on every lane in `mergeCheckReportSchema` and drop `PATCH_ID_ABSENT` | 0 · 1 red or behind · 2 could not run |
| `pnpm merge-check --since <sha>` | a push run on dev | the same over a landing already on the base, `<sha>..HEAD`, recorded as `landed`; its `verify` runs under `FORGE_LANDED_SINCE=<sha>`, so the cargo gates, migration order and the baseline ratchets measure that range too (`lib/base-branch.mjs`) | as above |
| `pnpm merge-check --lane fast` | a change a person approved in its live preview (REQ-39 BC-7) | the fast lane: `rebased-on-base`, the typecheck and the direct tests only — no integration tests, no `verify`; the report carries `lane: 'fast'`, and its `patchId`, which core also holds to the approved preview's and refuses `FAST_LANE_*` by name | as above |

**Every check is timed once** (REQ-36 BC-14, ISS-474). `lib/direct-test-run.mjs` makes each check a
check run as `packages/contracts/src/check-runs.ts` declares it: an id of its own, its kind
(`tests`, `typecheck`, `conformance` for `pnpm verify`, `base` for `rebased-on-base`), when it
started and how long it took. `test:changed`'s report (`{ head, checks }`, `--report <path>`, the OS
temp directory by default; a check run on a dirty checkout says so in its note) is the body of
`POST /api/issues/:id/checks`, which records each on the run session holding the issue on the box
that sent it; a resend adds nothing. The merge check runs a `probes` check per kept probe of a criterion the change claims; the review
is a kind no script here runs, and a check run by hand outside these scripts is timed only if its run
sends it.

**The record.** The merge check's report (`--report <path>`, the OS temp directory by default) is the
body of `POST /api/issues/:id/merge-check`, which refuses `MERGE_CHECK_INCOMPLETE`,
`MERGE_CHECK_KIND_MISMATCH`, `MERGE_BEHIND_BASE`, `MERGE_PROBE_MISSING`, `MERGE_PROBE_RED`,
`MERGE_CHECK_RED` and `PATTERN_ENTRY_MISSING` by name. A passing check records its checks as check runs, each with its kind and duration, and
core's `verification` record naming them — never a second copy of a duration. The
checks every merge needs are `REQUIRED_MERGE_CHECKS` in `packages/contracts/src/merge-check.ts`,
and `lib/merge-check.test.mjs` holds `lib/merge-check.mjs`'s copy to it, as it holds `FAST_LANE_CHECKS`
to `FAST_LANE_MERGE_CHECKS` in `packages/contracts/src/fast-lane.ts`. `probes` is on that list
(REQ-36 BC-9): the script reads the issue's criteria from `--probes <file>`, the saved
`GET /api/issues/:id/criteria`, and runs the kept probe of each criterion the change claims (ISS-472
round 5). A criterion stands, owing none, where its latest verdict is a pass or short at a commit the
base carries (`git merge-base --is-ancestor`); a skipped one owes none; every other is the change's.
The report's `standing` names each standing criterion and the verdict it read, and core holds that to
the criterion's live latest verdict. Each probe runs — a command by its argv in the checkout, with
`FORGE_PROBE_ORIGIN` set to `--probe-origin` where one is given; an anonymous request naming no
service against that origin. A replayer request, a service's request, or any request with no origin
cannot run here and is reported `none` with why. The report's `probes` binds each check to its kept
probe, and core holds it to the probes the claimed criteria keep when it is recorded: one not run, a
claimed observable criterion keeping none, or a standing reading core does not hold, is
`MERGE_PROBE_MISSING`; one red is `MERGE_PROBE_RED`. The fast
lane runs none (REQ-39 BC-7). The review is the mark's to ask, and each report names it as not run. A mark the project's `validation.mergeCheck: required` or an approved new pattern owes a
check is refused `MERGE_CHECK_MISSING` until a passing one stands at the commit marked.

**Where CI runs it.** A push to `dev` and a pull request into `dev` set the `changes` job's `scoped`
output, which runs `merge-check` and skips every other job; there `ci-passed` is red unless
`merge-check` succeeded, a skip included, while on every other event it accepts the skip as it
accepts any skipped job's. `lib/ci-passed.test.mjs` runs `ci-passed`'s own step from `ci.yml` under
each event's job results. A pull request is
checked at its head, not at GitHub's merge ref, so a branch behind `dev` is refused rather than
merged untested: branch protection's `strict` is off. `main`'s events never set `scoped`, so they
run the jobs they always ran, with `merge-check` skipped. `verify` runs no test suite: the
runner's `cargo test --workspace` left `check-runner-gates.mjs` with this change, and the
pre-push hook runs `pnpm verify --cheap` on every push and, under `PREPUSH_TEST=1`, `pnpm test:changed` where `PREPUSH_FULL` ran whole suites.
The hook tells its exit 1 (a check red) from its exit 2 (it could not run, so nothing was checked),
and `PREPUSH_BUILD=1` measures a new branch from its merge target (`lib/base-branch.mjs`), refusing by
name where none resolves, and builds `observability` and `contracts` before any consumer, since
a consumer loads their `dist/` at runtime and in its tests; `lib/pre-push.test.mjs` runs the hook in a fixture repository. A landed
push run (`--since`) says it checked what already landed, and asks for no record before a mark.

## whole-suite.mjs — the whole suite on one commit, the cut it gates, and the merge it names

REQ-36 BC-10 and BC-11, as Issue to release r20 draws `rule-suite`. A **whole-suite run** is `ci.yml`
on a schedule, or dispatched with `-f suite=whole`: the change filter is not consulted, every job
runs, and the `whole-suite` job concludes success only when every one of them succeeded. A skipped
job is red there, which is the opposite of `ci-passed`, because a whole suite that skipped a job did
not run the whole suite. No push or pull request reaches it (BC-17).

**A `whole-suite` check concluded `skipped` is no record.** Every run that is not a whole-suite run
(a push, a pull request, a dispatch without `suite=whole`) skips the job, and GitHub still records a
completed check run, concluded `skipped`, on the commit. The gate and the bisect both read past it:
it neither passes a cut nor refuses one, and it never stands in for a test result. On `main`, where
every push leaves one, reading it as red refused every cut and blamed the first landing after the
last green run (ISS-471's independent judge, comment 9da9b859).

| Act | Where it runs | What it reads | What it answers |
|---|---|---|---|
| `gate --commit <sha> --branch <b> [--dispatch [--wait <min> --poll <s>]]` | `cut-release.sh` step 1b for `main`'s X.Y.Z and -rc.N, on the box cutting | the `whole-suite` check on the commit; the CI runs in flight on it; a red run's jobs | 0 green · 1 `RELEASE_SUITE_NOT_GREEN` · 2 could not read |
| `bisect --commit <sha> --run <id>` | `suite-bisect`, on a red whole-suite run | the run's jobs that failed on their own steps; the last green whole-suite run on any commit the branch's last first-parent landings brought in; the check runs recorded on each landing since | the merge that broke it and the issue it names, or the range and every merge in it |
| `fanout --ran-on <branch>` | `nightly-fanout`, on a schedule | `on.push.branches` of `ci.yml` | a whole-suite dispatch onto every other gated branch |

**A dev cut reads no suite (owner, 2026-10-29).** `X.Y.Z-dev.N` is a snapshot of what forge-dev
served, cut once a day: it folds the fragments and records the version, and reads, starts and waits
on no whole-suite run, so a red suite on dev stops neither a cut nor a deploy. Every push to `dev`
deploys forge-dev (`.github/workflows/deploy-dev.yml`, which waits until `/api/version` reports the
pushed commit as `sourceCommit`), and the same workflow's `daily-suite` job starts the whole suite on
dev's head when no whole-suite run (titled `CI (whole suite)` by `ci.yml`'s `run-name`) started on
dev in the last 22 hours. The tag `dev-vX.Y.Z-dev.N` stays the dispatcher's, cut once forge-dev serves
the release (docs/adr/0002).

**What a red nightly on dev does, and does not (ISS-2032, REQ-140 BC-8).** It gates no merge, no deploy
and no dev cut: `ci-passed` on dev needs the `merge-check` job alone, which reads the branch's own
head and never the last nightly, and a branch is refused only by its own red
(`MERGE_CHECK_RED`, `MERGE_BEHIND_BASE`); `lib/whole-suite-cli.test.mjs` plants a red run on a dev
commit and watches the dev cut proceed and the same red on a `main` cut refuse
`RELEASE_SUITE_NOT_GREEN`. What it does is name: `suite-bisect` names the merge, or the range, since
the last green run, and the fix lands forward under a `@direct-test-of` line on the test that caught
it. Two consequences follow. **A nightly red for weeks bisects nothing**: with no green run in the
last 100 landings the range is the whole window (51 merges on 2026-12-21, after 37 red nights in a
row since 2026-11-14), so every red is fixed the day it first appears or the bisect stops being
evidence; the nightly's first red file after a green night is the one a person reads. **A red nightly
disables the cached pass of each test it names** (`lib/test-cache.mjs`, ISS-2033, below): a pass
recorded before the nightly finished is not served, one recorded by a run after it is, and a nightly
record no trusted writer signed turns the cache off by name. The whole-suite path never opens the
cache, so no green of a nightly or a cut is inherited.

**A flaky file stays in the suite, named (ISS-2038, REQ-140 BC-8).** There is no quarantine list, no
vitest `retry` and no skip. A file red in a nightly is `flaky` only where a hosted rerun of the same
commit (`gh workflow run CI --ref <branch> -f base=dev -f suite=whole`) reads it green and nothing it
imports changed between the two runs; any other red is a defect with its owner. A flaky file is a
`red` debt on the Audit carrying both runs, and its wait names what it never saw instead of answering
`false` (`packages/core/tests/integration/support-file-attach-e2e.test.ts` lists the acts owed), so the next hosted red names its cause.
It ends when two hosted reruns read it green or its cause is repaired; a raised timeout is neither.

**A main cut ends green or red, not "come back later".** For `main`'s lines `cut-release.sh` runs the gate with
`--dispatch --wait`: with no whole-suite run on the commit it starts one on the branch head (which
is the commit), and waits for it (`CUT_SUITE_WAIT_MINUTES`, 40 by default, read every
`CUT_SUITE_POLL_SECONDS`, 30). A run already in flight is waited on, never doubled. A red run where
no job failed on its own steps (`cancelled`, `skipped`, a runner that never started) is rerun once,
because a rerun settles it and a fix does not; a red run where a job concluded `failure` or
`timed_out` refuses at once, naming the jobs. A cut that comes back later would find a newer head
with no run, every time, on a branch that lands several commits an hour, so it never would.

- **The branch moves while the suite runs.** The release commit stays on the commit the suite
  passed and is merged onto the branch's head, head first, so the first-parent history stays the
  branch's landings. A conflict refuses by name and pushes nothing. The cut says how many landings
  rode along: a deploy that builds the branch head carries them, untested by this cut's suite; the
  next cut's suite tests them before the release that claims them. The tag hint names the commit
  the cut pushed, which is what forge-dev serves (`docs/adr/0002`): the merge onto the moved head,
  and the release commit only where nothing landed during the wait.
- **`--at <sha>`** cuts on an earlier commit of the branch, so a cut stopped while waiting (a tool
  time limit, a lost session) goes on waiting on the run it started instead of starting one on a
  newer head. A dispatch runs on the head, so `--at` on a commit with no run is refused.
- **`--no-push` is a rehearsal**: it reads, refuses as a cut would, and starts and reruns nothing.
- **The range is weighed before the push (ISS-1649).** `--range-run <runId> --project-id <id>` reports
  the commit about to ship to that release run (`forge-runner release range`, or `FORGE_RUNNER_BIN`),
  and only a range Forge takes is pushed, so a refused range leaves the branch and its version as
  they were. A gate issue marked merged after the roster was taken, whose landing that commit carries,
  joins the roster there (`packages/core/src/release-batch/range-join.ts`). Where the branch lands
  again before the push takes, the release is merged onto the new head, reported there and pushed. A
  dev cut that pushes without a run is refused `RELEASE_RANGE_UNCHECKED`.
- **A dev version left on the branch with no tag is taken by the next cut.** Its entries fold into
  the new version and its section goes, so no version on dev reads released with no tag (0.4.0-dev.959).
- **A refused cut after a batch has claimed its roster.** With the wait, these are the refusals the
  gate and the landing still meet:
  - a red on a test;
  - GitHub that cannot be read;
  - a run the wait outlasted;
  - a rerun that came back red the same way;
  - a dispatch or a rerun that GitHub refused, or that never showed on the cut commit;
  - `--at` on a commit with no run that is no longer the head;
  - a release commit that does not merge onto the moved head;
  - a head that no longer holds the cut commit;
  - a push the branch still refused after `CUT_PUSH_ATTEMPTS` (3) merges onto its moving head, which
    puts the checkout back on the cut commit and says to cut again with `--at` it;
  - a range the release run did not take.

  Every one takes the same way out: a release run that aborts on it with `pushed: false`, `carried: []` and a person's blocker holds the roster, which stops an `on-land`
  project re-cutting it every sweep tick; a person then records which release shipped the held rows
  (`packages/core/src/release-batch/shipped-in.ts:recordShippedIn`), since no sweep infers it (ISS-774).

**The bisect reads, it reruns nothing.** It bisects only the jobs of the red run that failed on
their own steps (`failure`, `timed_out`) and that the run judges: every job the `whole-suite` job
needs, read from `ci.yml` (`lib/whole-suite.mjs:unjudgedJobs`). `merge-check` is skipped in every
whole-suite run by design, so it is neither bisected nor named as a reason the suite went red; on dev
an old `merge-check` failure ended the range at the wrong merge (ISS-471's judge, comment
49f4b0cd). A red run with no job failed on its own steps names no merge and says rerun. The last
green whole-suite run is looked for on every commit the window of first-parent landings brought in,
through any parent: a merge of `origin/dev` into a local `dev` puts the branch's own line second,
and a green run there holds every landing it reaches, which are then no suspect. A landing reads
good on a green whole-suite run, or where every failing job recorded success on it; bad where a
failing job recorded failure. A red
whole-suite run is not read as bad by itself: it may be red for a job that is not failing now, or
for a cancelled leg, so its jobs' own checks on the commit are read as on any other run. A check of
another name is not read, since a merge check runs a selection and may not have run the test now
failing. The broken merge lies after the last good landing and at or before the first bad one after
it; where no record separates the landings between, the range is named whole. On dev, where a push
runs only the merge check, whose check run has a name of its own, the records are the daily
whole-suite runs, so the range is the landings between two of them.

**GitHub runs a schedule on the default branch only.** The nightly run is `main`'s; `main`'s
`nightly-fanout` would start dev's, but `main`'s `ci.yml` does not carry it yet, so dev's whole suite
comes from `deploy-dev.yml`'s `daily-suite` on the first push of the day. Once `main` carries the
fan-out, its dispatch is a whole-suite run that job reads, so dev still gets one a day. A dispatch
made with `GITHUB_TOKEN` is the one event that token may start a run with, which is why neither needs
another credential. `main`'s cuts are gated as the table says: a pushed commit there carries a
skipped `whole-suite` check, which is no record, so its first cut starts the whole suite and waits
for it.

## check-source-language.mjs — English-only source policy

Fails if any `.ts`/`.tsx`/`.md` file under `packages/web-v2/src/` or `packages/core/src/` contains non-allowlisted diacritics. See ISS-65 for context — the project is English-only across UI strings, identifiers, comments, docs, and tests, after ISS-43 leaked Vietnamese copy onto `main`.

### Modes

- `--staged` (default): scans STAGED content of files in `git diff --cached --diff-filter=ACM`. No hook runs it on `dev`: `.githooks/pre-commit` is empty there.
<!-- doc-citation: unchecked `src/` — the plural: each package's own source tree, not one directory. -->
- `--all`: walks the working tree across both `src/` trees. Used by CI (`.github/workflows/ci.yml` `lang-check` job).

Exit codes: `0` clean, `1` violations found, `2` invalid invocation.

### Allowlist (per-line, evaluated in order)

1. **Brand-name literals** — small inline allowlist of foreign-glyph proper nouns (`Pokémon`, `café`, `naïve`, `résumé`, `cliché`, `façade`, `jalapeño`). If every diacritic on the line is part of an allowlisted brand, the line passes.
2. **Language picker entries** — line containing both `value: '<lang-code>'` and a `label:` token. Pattern: `{ value: 'vi', label: 'Tiếng Việt' }` legitimately needs the native script as the label value.
3. **`i18n-allow:` directive** — line ends with `// i18n-allow: <reason>` (or the `/*` / `<!--` variants). Same-line scope only; reason text is required.

### Bypass

CI cannot be bypassed — translate the offending strings or add an `i18n-allow:` directive with a reason.

## check-copy-budget.mjs — web copy strings and core's sentences are short

Every English string in `packages/web-v2/src/**/copy*.json` and `lib/i18n/copy/**` is at most 12
words, a placeholder counting as one (REQ-43 BC-1, BC-2, BC-4, BC-6). So is every English sentence
of a registry `sentences` names, the sentences core writes for pages (BC-11): `packages/contracts/src/said-keys.ts`
by `symbol` (`SAID`, each entry's `en`), and `packages/contracts/src/checklist-registry.ts` by
`fields` (every `title`, `prompt`, `fix`, `label`, `recommended` and `note` a checklist's records
hold, keyed by the ids around it, `feedback_triage.kind.prompt`; `scripts/lib/copy-budget.mjs:fieldSentencesOf`).
A registry is read from its source's syntax, and a sentence it cannot read — an `en` that is not a
string literal, a field built by a call or a concatenation — stops the check naming its key, since a
sentence skipped is never held; a field naming another declaration (`labels[value]`) is a label held
there, and is not read. What a string is comes first from conventions declared in `.forge/conformance.json`
(`checkers.copy-budget`) for its key:
- a refusal or confirmation is a key `refusalKeys` lists, exactly, and holds at most 20 words: a key's
  name never makes one (`label.hintThreadStatus.failed` is a state, `x.revoked` a status), so each
  listed key is a deliberate act and one no file holds stops the check;
- an empty state is a key whose last segment matches `emptySegments`, and holds at most 2;
- an explanation is a key whose last segment matches `explainSegments` (`hint`, `intro`, `help`,
  `emptyMessage`, …), and is refused at any length.
Then, for a key naming none of the three, from the string itself (ISS-496 round 2: a release judge
found the same sentence refused under a key ending in `Hint` and passed under `summary`):
- a text matching one of `explainShapes` is an explanation, refused naming the shape it took: a
  second sentence after the first, a gloss after a colon (`Not tracked: it goes live outside Forge`;
  a value holding a placeholder, or a CODE before the colon, is not one), a purpose clause (`To stop
  one, run …`);
- a text `emptyLead` matches — it opens on `No`, `None`, `Nothing` or `Empty`, or is a lowercase
  `no …` or a `Not …` that ends on `yet` (`no note yet`, `Not recorded yet`) — is an empty state.
The shapes read the form an explanation takes, not its meaning: a single sentence that explains in
none of them passes, and that is the check's limit, left to the judge reading the page.
A registry may declare its own `emptySegments`, which replaces the copy files' one for its keys:
core names a sentence by its reason (`noRunner`, `noToken`), so `no<X>` there is not an empty
state, and `SAID` holds only `empty`, `none` and `nothing` to two words by key.
A convention or a shape the manifest does not declare stops the check with exit 2, and so do a declared
`baseline` and a missing `sentences`. Each string over budget is refused naming file, key, count and the budget for its
kind. There is no baseline and no amnesty. Only English is read, since the other languages
translate it. The rule's text is the Copy rule in `docs/patterns/screen.md`.

A sentence written anywhere else is read too (ISS-496 round 3, `scripts/lib/copy-budget.mjs:everyCopyOf`):
every string, template and `+` concatenation in a web source file, and in each file or directory
`checkers.copy-budget.sources` names (the contracts files whose sentences reach a page, with `only`
the declarations to read, and core's `needs-you*.ts` builders), is held to 12 words wherever it sits:
a constant a component renders, an array element, a `toast.error("…")` argument, a concatenation a
function returns. A string given to `toast.error`, `new Error`, `throw`, a validator's message
(`.regex(re, "…")`, `ctx.addIssue({ message })`) holds 20 by where it is, never by a name. Not read:
an import path, a property name, a comparison, a `.describe(…)` or a log line.

Copy a source file writes inline is copy none of this can read, so none is allowed (ISS-496 part D,
`scripts/lib/copy-budget.mjs:inlineCopyOf`, configured by `checkers.copy-budget.inline`). Every
non-test `.tsx` and `.ts` under `scanRoot` is read from its syntax: JSX text, a string literal given
to an attribute `inline.attributes` matches (`title`, `label`, `placeholder`, `aria-label`, `*Label`,
…), a literal a JSX expression renders through `?:`, `??`, `||` or `&&` (`{ref || "Document"}`), and
an object property those names match (`{ label: "Runs" }`, a nav entry or sort option rendered
later). Each is refused naming file, line and the words. A literal with no plain word — a URL, an
address, a path, a format such as `sat_…` — is data, and a value shaped like a copy key
(`nav.runs`, `hintIssueStatus`) names copy; neither is copy. A literal passed to a call (`t("…")`,
`cn("…")`) is never read, and neither is one held in a variable or a property of another name and
rendered later: that is the check's limit. What a function returns and a map keyed by code hold are copy too (ISS-1477,
`scripts/lib/copy-budget.mjs:returnedCopyOf`): a string or template literal a `return` or an arrow's
expression body gives (through `?:`, `??`, `||`, `&&`), and the string value of any property of an
object literal at any nesting, whatever its declared type, wrapper or key style (a `Record`, an alias,
`satisfies`, a nested map, a returned object, an `export default` object, a class getter's object, an
object given to a call), a string written into a property or element access (`errors.email = "…"`,
`errors["k"] ??= "…"`; `=`, `??=`, `||=`, `&&=`, through `?:`), a string enum member's value, a class
property's initializer and a parameter's default value. Each is held to 12 words, naming file, line and key; a string that is not sentence-like (a class list, a
path) is data and is not read. `inline.skip` names each directory that is not a page, with why: the test fixtures,
guides and docs, which REQ-43 scopes out, and the design gallery at `/dev/design`, whose sample data
renders the blocks for the people building pages. A skip naming a directory that no longer exists stops
the check.

Core's keyed maps and page lines are read wherever they sit, not only in the files `sources` lists (ISS-1746,
REQ-43 BC-11). Every top-level `Record<…, string>` (or `{ [k: string]: string }`) `const` under
`checkers.copy-budget.keyedMaps.dir` is read by a source, classified in `keyedMaps.notPage` (a `file` or
`dir`, with `why`: an agent's text, a log, data), or refused by name, so a map nobody classified cannot
hold a "Reviewer not recorded for this item" unread (`scripts/lib/copy-budget.mjs:keyedMapsOf`). A map of
objects or one with no type annotation is not found: the limit of the shape. `keyedMaps.deferred` is the
priced amnesty for a page map over the budget today: its `names`, `why` and what `ends` it; the strings
are still counted, and an entry whose strings now hold the budget stops the check, so it is dropped when
it ends. A `sources` entry with `props` reads only the strings that are the value of a property it names,
in every file of its `dir` (`^(voidReason)$` over core: the line a question's Activity prints), so a
composed page message written under that name is held to the budget in a file nobody listed.

## The web suite's language checks — Forge is English only

The owner ruled on 2026-10-08 that Forge is not multilingual, and ISS-1071 removed the Vietnamese
chrome with every reader of it: a copy file holds `en` alone, and one holding another language is
refused by name when the copy is composed (`packages/web-v2/src/lib/i18n/product-copy.ts:composeCopy`).
A reader asked for another language (`productCopy`, `copyLocale`, `copyOr`, `productCopyTemplate`,
`said`) throws naming it rather than drawing English in its place (`englishOnly`), proven by
`packages/web-v2/src/lib/i18n/copy-files.test.ts` and `packages/web-v2/src/lib/i18n/copy-readers.test.ts`. Text a person or a run
wrote in Vietnamese is content, not chrome, and keeps its written-language mark.

Kept, because they are about structure rather than language: the walking test still renders every
screen and refuses one that draws no words, a raw copy key, the marker for a key this build lacks, or a
blank label (`packages/web-v2/src/test/unread.ts:unreadIn`); a key two copy files hold
(`composeCopy`); a re-added `product-copy.json` (`scripts/split-product-copy.mjs --check`), and a home
its table names whose copy file is gone, or an edit in another language, which a carry refuses by
name (`scripts/split-product-copy.mjs:refusalsOf`). `check-source-language` still keeps Vietnamese out
of source.

## check-lazy-module-init.mjs — importing a core module does no work

`packages/core/src/lib/env.ts` validates the whole environment on the first READ of `env`, and
`packages/core/src/db/client.ts` constructs the postgres pool on the first read of `db`. Both used
to do it at module scope, so importing anything whose graph reached either did that work — and on a
missing variable, threw inside the import.

That failure has no test in it.
<!-- doc-citation: unchecked `env.ts:137` `db/client.ts:3` `knowledge/service.ts:3` — quoted verbatim from a CI log. A stack frame records where a process was at one moment; it is evidence, not a citation, and rewriting it would falsify the quote. -->
CI on PR #457 reported `1 file failed` with the file itself reading
`3 tests | 3 skipped`, no assertion anywhere in the job, and a three-frame stack: `env.ts:137` →
`db/client.ts:3` → `knowledge/service.ts:3`. The unit suite is floored by
`packages/core/vitest.setup.ts`; `packages/core/vitest.integration.config.ts` carries no
`setupFiles`, which is where it bit.

A third export joined them with ISS-18: `RULES` in `packages/core/src/lib/rate-limits.ts` reads
`env` on every read, so a route file writing `rateLimit(RULES.x)` at module scope validated the
environment when imported. A caller now hands `rateLimit` a function returning the rule.

**An import is matched by where it resolves, not by how it is spelled.**
<!-- doc-citation: unchecked `config/env.js` `./env.js` — import specifiers as written in source, not paths in this tree. -->
Matching the specifier's tail — `config/env.js` — missed `packages/core/src/lib/rate-limits.ts`
for as long as it existed, because it sits beside `packages/core/src/lib/env.ts` and imports
`./env.js`; 22 import-time reads went unreported while this gate was green.
Resolving each relative specifier from the importing file closes that, and the lazy modules
themselves are scanned too rather than skipped.

This checker is what keeps them lazy, because the property is invisible in a green run: one new
module-scope read puts the side effect back for every module downstream of the file that does it,
and breaks nothing on the day it lands. No type can hold it — `env.UPLOADS_MAX_BYTES` is legal
wherever `env` is in scope, which is what an import is for — so the rule is a walk over the
TypeScript AST.

**The rule is "does this read run when the file is imported", which is not "is this read outside a
function".** Its consequences:

| Shape | Caught | Why |
|---|---|---|
| `const n = env.PORT` at module scope | yes | runs at import |
| `(() => env.PORT)()` at module scope | yes | an IIFE body runs at import — the first version of the checker climbed one parent and missed this, because `(…)` puts a `ParenthesizedExpression` between the arrow and the call |
| `import * as config` then `config.env.PORT` | yes | a namespace import reads the same value; a checker that understood only named imports would report the file clean |
| `class C { [env.PORT]() {} }` | yes | a computed member name is evaluated where the class is, not where the body is called |
| `cors({ origin: (o) => env.CORS_ORIGINS.includes(o) })` | no | a callback the caller invokes later, which is the shape the fix introduced on purpose |
| `Pick<typeof db, 'select'>` | no | a type query erases at compile time; 24 of core's 26 module-scope mentions of `db` are this, and counting them would make the gate 92% noise on its first run |
| a read in the THEN branch of `if (isMain) { … }` | no | the entrypoint guard is false precisely when another module is importing the file |
| a read in that guard's ELSE branch | yes | the else branch runs on every import, which is the case the guard is meant to be about not doing |
| `if (import.meta.url === import.meta.url) { … }` | yes | the comparison must name `process.argv` on its other side, or an always-true test would be a two-token way of silencing the gate |
| a read outside that guard in a module's index file | yes | the guard is a block, never a whole-file exemption |

The last four rows were holes this checker had on its first version, found by the whole-set review
of the change that added it.

**What it cannot hold**, stated here because a gate whose limit is unwritten gets read as holding
more than it does: a NAMED function called at module scope runs at import, and a syntactic walk does
not follow that call. Nothing in core does this today.

`--all` is the only mode, and the checker refuses anything else by name. A run that can narrow its
own scope reports clean on a tree that is not — which is also why the checker exports
`importTimeReads`, to be called with fixture text, rather than taking a `--scan-root` flag.

## check-outside-reads.mjs — a test reading a file by path declares it

A test that reads a file outside its package by path — `readFileSync(new URL(…, import.meta.url))`
on `packages/runner/crates/runner-transport/src/status.rs` — reaches it by no import, so the direct
selection (`lib/direct-tests.mjs`) ran none of the tests that check it on a change to it alone, and on `main` the `core` job's
`changes` filter did not match it either: a skip that read as a pass (ISS-134). The test declares the
path with the declaration the selection already reads, `// @direct-test-of <path>`, and this refuses
an outside read no declaration covers, naming the test, the line and the line to add. It also refuses
a declaration outside the test's package that the `changes` filter of its job does not match, naming
the test, the declaration's line and the filter line to add: each
collection in `VITEST_COLLECTIONS` names its job (`ciJob`), the job's `if:` names the filter outputs
it runs on, and a declared directory matches only a pattern covering every file under it. A filter
line names the one file rather than the other package's tree, so a runner change does not start the
core job. A test declaring `@gate-input whole-tree` runs on every change and is left to
`check-whole-tree-gates`.

It reads source with core's TypeScript compiler, so it sees a path only where the test spells it from
values it can evaluate: string literals, `__dirname`, `import.meta.url` / `dirname` / `filename`,
`new URL`, `join`, `resolve`, `dirname`, `fileURLToPath`, a template or `+` onto one of those, and a
`const` bound to them in the file or exported by a module it imports (up to three hops). A path
handed to any call that does not build, compare or print one (`NOT_READS`) is a read, the test's own
helpers included. What it does not see, and the price of each:

| Not seen | Why, and what closing it costs |
|---|---|
| A path built from a parameter, a loop variable or a value computed at run time | Only a run sees it; `lib/whole-tree-guard.mjs` watches calls but only for listings of the root. Watching every read at run time and attributing it to a package is the guard's machinery applied to every file, every run. |
| A glob pattern string (`globSync('docs/**', { cwd: ROOT })`) | The pattern is a string, not a path value. A listing below the root this way passes; the whole-tree guard refuses only one covering the root. |
| A read inside the test's own package | Not this issue's: on `main` the job's filter covers the package. On dev the direct selection misses it the same way, and the declaration is the same fix. |
| Rust tests | The runner is selected by module (`runnerSelection`), and an `include_str!` of an asset is no `.rs` file; a reader of its own is the cost. |

```bash
node scripts/check-outside-reads.mjs   # 0 every outside read declared and filtered · 1 a refusal · 2 could not run
```

## test-cache.mjs — a passing unit test is not run again on inputs it already passed on

REQ-140 BC-7 (ISS-2033). `pnpm merge-check` reads a pass a trusted writer recorded and skips the
test, naming it `inherited-pass`. **On a developer's machine it is on** (`localWriter` in
`.forge/test-cache.json`): a run outside CI signs each pass with a key kept in the cache directory,
never committed, and reads back only passes that key signed, so an unchanged task hits. **In CI it
ships off**: no `trustedWriters` is declared, so nothing is read and nothing is reused until a person runs `node
scripts/test-cache.mjs keygen`, commits the public key under `trustedWriters` and holds the private
key as the CI secret `FORGE_TEST_CACHE_SIGNING_KEY` (with `FORGE_TEST_CACHE_KEY_ID`) on the
self-hosted runner. Turbo's remote cache was weighed first and does not fit: it keys a package task
and replays a log, where the unit here is one test file chosen by the direct selection, and a
replayed log once reported green over tests that never ran.

**The unit and the key.** One unit test file of a unit collection, under its collection's config. The
key is a sha-256 over eleven input digests, each one a column of the matrix
`lib/test-cache.test.mjs` varies alone: `code` (the files the test imports, followed as the direct
selection follows them, `import.meta.glob` and `@direct-test-of` files included, plus the sources of
the workspace packages the collection loads built), `tests`, `helpers`, `fixtures` (non-code files
beside the test, declared by it, or imported), `lockfile`, `generation` (migrations, schema, the
modules map and the committed contracts), `config` (the root and collection manifests, tsconfig and
vitest config), `command`, `toolchain` (node, platform, architecture, `packageManager`), `env` (the
names `.forge/test-cache.json` lists, nothing else) and `selection`. A test declaring
`@gate-input whole-tree` has no key and is refused by name.

**What is never reused.** An integration task: `cacheabilityOf` refuses it at the cacheable-task
boundary and `runVitest` offers the cache to `direct-tests` only, so it executes every time. A
whole-suite run: it neither reads nor writes, and a pin test holds that only `merge-check.mjs` and
the operator door import the cache. A fail: a red run records nothing.

**Who may publish a pass.** An entry is an Ed25519 signature over its key, scope, file, commit and
time. A reader verifies it against the public keys the manifest declares; an entry signed by another
key, under an unknown id or edited after signing is refused and counted, and a run records only
under `CI=true` with the declared writer's private key (any other key is refused by name). The cache
directory is the trust boundary: write access to it is trusted CI's alone.

**What the report keeps apart.** `testResults` in the merge-check report: `freshPass` (a count),
`inheritedPass` (file, key and the commit the pass was recorded at), `baseRed` and `flaky` (the
reruns, by file) and `notRun` (selected, never reached). It is sent only where one of the four lists
holds something, so a report of fresh passes is the shape an older core still takes; core records
`inherited-pass` and `not-run` as record fields beside `base-red` and `flaky`.

**What the key cannot see.** A test that reads a file by a path it computes, inside its own package
and undeclared, reaches no import and no fixture the key names; declare it (`@direct-test-of`), as
the selection already asks. A developer's local pass is signed by a key that machine alone holds, so it is never
another person's inherited pass.

`node scripts/test-cache.mjs explain <test file>` prints each digest and the key;
`record-nightly <commit> <test file>...` is how the nightly job tells the cache which tests it named
red (the whole-suite job does not call it yet: the cache is off until it does).

## check-comment-budget.mjs — a code file carries at most 2% comment lines

REQ-140 BC-5 (ISS-2029). The owner's target is at most 1 to 2% comment lines in a hand-written code
file; the tree stood at 12% when this gate landed, and 5,485 of 8,102 measured files were over 2%.
The gate is the ratchet, and the sweep that drains it is separate work.

**What is counted** (`lib/comment-budget.mjs`, which reads a text once with a scanner for strings,
template literals and regular expressions): the numerator is a non-blank line that carries prose
comment text, whole-line, inside a block comment or trailing after code; the denominator is every
non-blank line. A file under 50 non-blank lines is not measured, since one comment line is already
2% there. A **directive** is not a comment and is left in the denominator: `eslint-*`, `@ts-*`,
`biome-ignore`, `istanbul`, `c8` and `v8 ignore`, `@vitest-environment`, `@jsxImportSource`,
`@direct-test-of`, `@direct-test-when` and `@gate-input` (test selection reads these lines, so they
never leave a file), `/// <reference`, a shebang, and a licence header at the head of a file. A
**generated** file (a name `*.generated.*`, or a `@generated`, `AUTO-GENERATED`, `Code generated` or
`DO NOT EDIT` line in its first three) follows its generator's rule; the run prints how many it left
out. Measured against TypeScript's own scanner over all 8,118 tracked code files, the two agree on
every line that carries a comment except a shebang, which TypeScript does not treat as one.

**The ratchet.** `.forge/comment-budget-baseline.json` freezes each file over 2% at the number of
comment lines it carried, and `.forge/conformance.json` `axes.form.alsoBaseline` declares it
`improves: down`, so `conformance-status` refuses a re-freeze that adds a file or raises a count. The
checker refuses a new file over 2% (`over`), a frozen file past its number (`grew`) and an entry that
covers nothing (`stale`: the file is gone, under the floor, or within 2%). `--lower` deletes stale
entries and lowers a number to today's, and never adds or raises one; `--freeze` writes the first
baseline and refuses once one exists; `--worklist` lists the files furthest over. Every entry ends on
one condition, stated in the baseline's `$endsWhen`: the file carries at most `floor(2% of its
non-blank lines)` comment lines, or is deleted.

**What it does not decide.** Whether a class of file is excepted (tests, docs-as-code, kernel
invariants) is the owner's: none is, and tests are measured like any file. Rust and SQL are not read.
Obsolete comments are removed apart from rationale, and a sweep keeps every directive: a before and
after test-selection equivalence test (`lib/comment-budget.test.mjs`) holds that a text stripped of
its prose comments selects the same tests, over every tracked test file.

## check-test-signal.mjs — low-signal test guard

Flags a test FILE that is mostly
declaration-shape assertions (`.columnType` / `.notNull` / `.hasDefault` / `.primary` /
`.isUnique` / `.dataType`) — assertions that restate what the declaration already says and
so can only fail on an intended change. FK `.onDelete` is deliberately not flagged.
Zero tolerance since the baseline was deleted empty (`{ files: {} }`: nothing was frozen, so the axis
claimed level 2 over no old debt); an exemption would be a priced entry in `.forge/conformance.json`.

The registry read and the staged-file collection are
`lib/checker-config.mjs`; what lives in this script is the
analyzer — which files to read and what to count in them. Thresholds and regexes are
`checkers.test-signal` in `.forge/conformance.json`, and deleting that block degrades to the
built-in defaults rather than to an empty scope.

## lib/checker-config.mjs — the manifest reader

The checkers' shared read of `.forge/conformance.json`. It also held the per-file freeze
(ISS-848) until the last frozen baseline of that shape was deleted empty, and the freeze with it. What it holds is `readManifest` / `checkerConfig` / `scopeConfig` / `tunedConfig`,
`parseMode` and `stagedFiles` (an unreadable manifest or a failed `git diff --cached` is an error the
caller exits 2 on, never an empty answer a hook would report clean). What stays in each checker is
its analyzer.

`scopeConfig` refuses an absent manifest and `tunedConfig` degrades to defaults, which is not an
inconsistency: a scope list has no meaningful default, so inventing one measures directories the
manifest never declared, while `.forge/conformance.json`'s own `$comment` promises that deleting a
threshold block degrades to built-in behaviour.

`scripts/**/*.test.mjs` is collected by `packages/core/vitest.config.ts` and by nothing else, so
a test of a script runs under the `core` job — which `ci.yml`'s `changes` filter triggers on `scripts` as well as
on `packages/core`. Locally such a test needs `turbo.json`'s `test.inputs`: without
`$TURBO_ROOT$/scripts/**` a scripts-only change is outside `packages/core`, so `pnpm test` replays
a cached log and reports green over tests it never ran. Measured 2026-08-30 on the same touched
tree: cache HIT without that input, cache MISS with it.

## conformance-audit.mjs — the only check whose subject is the setup

`conformance-status.mjs` asks whether each axis does what it claims. This asks whether the setup
*around* them still has the shape `.forge/conformance.json`'s `profile` claims. Without it the
protocol is content-free: a repo can gate nothing, declare a profile, and be perfectly conformant.

R7 is the only rule here that runs anything, and it has to. The others read the setup off disk;
whether `archmap check` can resolve the graph it covers is only knowable by asking it. Ceiling:
`checkers.archmap.maxUnresolvableEdges`. It exists because `.forge/archmap/` is vendored and
`archmap install --force` re-vendors it from an upstream checkout — dropping this repo's `--ts-config`
support would take the count from 171 straight back to 998, silently, while every contract kept
printing `0 violations`.

| | Rule | Broken here on |
|---|---|---|
| R1 | an entrypoint exists | the repo had 6 checkers and no command for months |
| R2 | every check proves it scanned something | `core typecheck` and `conformance levels`, 2026-08-14 |
| R3 | every declared baseline, `alsoBaseline` included, has a direction | all four until `improves` was added; then 3 of 6 again, because the loop read only `spec.baseline` |
| R4 | every `ci-passed` needs-job is asserted by it | `archmap`, measured 2026-08-13 |
| R5 | both meta-checks present | — |
| R6 | no blocking level without CI to block with | — |
| R7 | the relations gate can resolve the graph it claims to cover | `archmap check` dropped 841 of 997 edges, 2026-08-23 |
| R8 | no CI step runs where it cannot fail | the desktop Rust gate, `continue-on-error: true` for months behind a comment promising cleanup |
| R9 | every **declared** severity biome exits 0 on (`warn`, `info`, `on`) is counted by a baselined checker — it reads the configs, so a rule left non-blocking by preset default is out of its reach | `packages/core`'s 280 `warn` diagnostics, invisible to R1–R7 because all seven judge a *declared* axis |
| R10 | every declared axis declares a numeric level of at least 2 | R1–R9 all skip an axis that is not level 2, and `hardened` needs only 4 of 5 — so an axis could declare 1, omit the key, or quote the digit, and pass the audit |
| R11 | one branch set across the merge gate, and the merge target is in it | `ci.yml` triggered on `[main]` alone, so a pull request into any other base would have run no CI at all and reported no failure (ISS-1304) |
| R12 | every `ci.yml` job but `ci-passed` is in exactly one of its `needs`, `$postMerge.jobs` and `$wholeSuite.jobs`, and every declared job exists; `$wholeSuite`, which blocks the release cut, names an axis and a level 1-3 | nothing yet — written with PR #814, which took four jobs out of `needs`: without it the next job left out would block nothing and be declared nowhere. ISS-471 added the third list, and its axis and level once the independent judge found it had neither |

Profiles bound **shape**, never tool choice — `baseline` (one axis measures) · `standard` (two axes
block, both meta-checks) · `hardened` (every declared axis blocks, every needs-job asserted). "Two
axes blocking" ports to any stack; "must run biome" does not.

```bash
node scripts/conformance-audit.mjs      # 0 meets the claim · 1 does not · 2 cannot audit
```

Exit `2` on an unreadable manifest, an unknown profile name, or a manifest with no axis at all.
With no `profile` declared it reports the highest one the repo would meet and exits on the rules
alone.

It audits shape, not worth: a repo can pass all twelve with an axis measuring something pointless. That
is deliberate — choosing what to measure is the repo's call, and a tool that ruled on it would start
dictating stacks.
