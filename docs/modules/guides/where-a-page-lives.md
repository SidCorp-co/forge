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
| the platform's teaching snapshot, served at `/api/guides` | how an agent uses a Forge feature well: when to call its doors, how, and what each answer means | `agent` | the database | the home: `packages/core/src/guides/registry.ts:getGuide` sets it on every guide it reads | `packages/core/src/guides/guides-taught.test.ts` |
| the `integration_guides` table | an external service, per organisation | `agent` | the database | the home: `resolveGuide` in `packages/core/src/guides/integration-guides.ts` sets it on every row it returns | — |
| `docs/` | how the code works | none | never | — | — |

## Why each home is where it is

- **A screen changes with the frontend**, so its page is bundled into the web build and changes in
  the same pull request. The backend never reads that folder.
- **How a feature is used is taught, and what teaches an agent changes without a core release**
  (REQ-140). Every guide is a teaching text (below): its title, summary and body. Core keeps its slug,
  its line in the capability index and the doors whose cards it renders from the catalog
  (`packages/core/src/guides/catalog.ts`). A project's own guidance beside them is its knowledge
  entries (`/api/projects/:id/knowledge`).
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
moved, `.forge/teaching-literals.json` names it and only falls: what it still names is prompt layers
and conduct text, no guide.

A guide longer than the session budget is read in pages. Its first page is the guide's own text and
lists the others, each with the step or situation it is for and its address
(`packages/core/src/knowledge/teaching-slugs.ts:TAUGHT_GUIDE_PARTS`); a page never exceeds the budget as it
is served, and where the cards of its doors would push it past, each door is one line naming where
its card is read.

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
in one call; a project's or an org's first set goes back to the tiers below. `GET .../teaching` lists
what each tier holds and who changed what, when and why, and `GET .../teaching-snapshots/<id>` reads
any set back, whatever its state. A person reads the same on the project's agreements page.

`tier-policy` is one such text that core parses rather than hands an agent: a JSON policy of which
resource is which tier and what each tier allows (`packages/contracts/src/tiers.ts:readTierPolicy`). A
write past the boundary core holds, or with one setting against another, is refused by name, and core
reads the entry in force at each act, uncached.

The doors sit at `/api/admin` (an instance admin, the platform tier, which the public guide corpus
reads), `/api/orgs/:orgId` (an org admin) and `/api/projects/:id` (a project admin). A text with no
entry at any tier is refused `TEACHING_TEXT_MISSING`, never answered from a default in core; a
migration seeds the platform tier (`teaching_seed` in its SQL) when a text moves out of code.
