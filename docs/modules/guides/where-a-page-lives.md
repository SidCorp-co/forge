# Where a documentation page lives

Forge keeps documentation in four homes. This is the one statement of which page goes in which,
who each is written for, and how it has to read. The READMEs of the homes and the header comments
of the modules that serve them point here rather than restating it.

**A page lives with the thing it describes.** A screen ships with the frontend. How an agent uses
a Forge feature ships with core. An external service lives in the database, where it can be corrected
without a release. How the code works is not shipped at all.

| Home | Describes | `audience` | Ships | Declared by | Checked by |
|---|---|---|---|---|---|
| `packages/web-v2/content/help/` | how to use Forge, on its screens | `user` | the web build | each page's front-matter | `readPage` and `readAudience` in `packages/web-v2/scripts/help-frontmatter.mjs`, at `pnpm gen:help` |
| `packages/core/src/guides/registry.ts`, served at `/api/guides` | how an agent uses a Forge feature well: when to call its doors, how, and what each answer means | `agent` | core | `audience` on each `ForgeGuide` in `packages/core/src/guides/types.ts` | the type |
| the `integration_guides` table | an external service, per organisation | `agent` | the database | the home: `resolveGuide` in `packages/core/src/guides/integration-guides.ts` sets it on every row it returns | — |
| `docs/` | how the code works | none | never | — | — |

## Why each home is where it is

- **A screen changes with the frontend**, so its page is bundled into the web build and changes in
  the same pull request. The backend never reads that folder.
- **How a feature is used is taught, and what teaches an agent changes without a core release**
  (REQ-140). A registry guide that has not moved still ships with core, and that is the amnesty
  `.forge/teaching-literals.json` prices, not the rule: a guide moves to the teaching snapshots
  below, and the registry keeps its index line and the doors' cards it renders from the catalog. Runtime-editable,
  per-project guidance already exists one tier down, as project knowledge entries
  (`/api/projects/:id/knowledge`).
- **An external service changes on someone else's schedule.** A guide about it is a row per
  organisation, so it can change without a Forge release. It shares the registry's slug space as
  `integration-<provider>`, and a row shadows the code default of the same slug when a project
  member reads it (`GET /api/projects/:id/guides/:slug`). No route writes the table: the
  organisation write routes went with cleanup round 2 (`0e66a2884`), so a row is written in the
  database itself.
- **The code describes itself.** `docs/` is read in the repository by contributors, operators and
  coding sessions, and is never served to anyone.

## The `audience` field

`audience` takes one of two values — `user`, `agent` — and it decides the door
of the public documentation a page sits behind, the voice it is written in, and the home it lives
in. The two name the readers a **served** page can have. `docs/` is never served, so its pages
declare no `audience`: their home is their declaration, and the requirement that every page carry
the field means every page that is served.

Each served home admits only one of the two. Core's two homes admit `agent` alone, and a help
page may not be `agent`, for the same reason: the agent door promises every page behind it as plain
markdown at `/api/guides/<slug>.md`, which only core can keep. The public documentation reads the
value core declared for each guide, in `coreAudience` (called by `fromGuide`) in
`packages/web-v2/src/features/guides/corpus.ts`, and refuses one with no `audience` or one it cannot
place.

## How each audience's pages read

| `audience` | The rule | Checked by |
|---|---|---|
| `user` | Names nothing the screen does not show: no file path, no table or column name, no MCP tool name, no status in its stored form, and no promise of how long anything takes. `forge-runner` is allowed — it is the program a runner's owner installs and types. | review |
| `agent` | Every page teaches an act: when to take it, how, and how to read what comes back, a refusal included. A page that only describes belongs to the other one. | review — a script looking for rule words passes every guide on the word "only", which grades nothing |

A page that cannot pass its own audience's rule is in the wrong home or is written for the wrong
reader.

## What core holds, and what it does not

REQ-140 BC-2 writes the boundary down. `scripts/check-teaching-literals.mjs` enforces the first half.

| Core source holds | Knowledge or config holds, changed with no core release |
|---|---|
| The mechanism that reads a taught text, and the catalog that renders each door's card | Guides, prompt layers, persona, conduct, wording and budgets of the room and bot agents |
| Kernel input refusal by name: job, session, run, state, transition, evidence, retry, escalation | How an agent should use a door, and what to do after a refusal |
| Secrets, credentials and what leaks to a user: the safety bars | Which reply is better, which route is worse, how a weak answer is worded again |
| Protocol and validation errors, and safe defaults | Anything a conversation or a daily review learns |

A text that teaches is a knowledge write that takes effect on the next read. Until each one has
moved, `.forge/teaching-literals.json` names it and only falls.

## How a taught text changes

A moved text is an entry of a snapshot at one of three tiers: the platform's, an org's or a
project's (`teaching_snapshots`, `packages/core/src/knowledge/teaching.ts`). A reader gets the
project's entry over its org's over the platform's; an entry written `locked` at a lower tier is
the one every higher tier reads, and a higher tier's write of that slug is refused
`TEACHING_LOCKED`.

A write (`PUT .../teaching/<slug>`) builds a candidate from the tier's active set and changes
nothing a reader sees. It is refused by name, and the active set stays, when it would leave a text
core reads with no entry (`TEACHING_REQUIRED_MISSING`), when a text passes the 16,384-byte session
budget (`TEACHING_TEXT_OVER_BUDGET`) or when it teaches a door this build serves no card or route
for (`TEACHING_DOOR_UNKNOWN`). Activation (`POST .../teaching-snapshots/<id>/activate`) is one
transaction that refuses a candidate built on a set that is no longer active
(`TEACHING_CANDIDATE_STALE`), and `POST .../teaching-snapshots/rollback` puts the previous set back
in one call. `GET .../teaching` lists what each tier holds and who changed what, when and why.

The doors sit at `/api/admin` (an instance admin, the platform tier, which the public guide corpus
reads), `/api/orgs/:orgId` (an org admin) and `/api/projects/:id` (a project admin). A text with no
entry at any tier is refused `TEACHING_TEXT_MISSING`, never answered from a default in core; a
migration seeds the platform tier (`teaching_seed` in its SQL) when a text moves out of code.
