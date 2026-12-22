import { OWNER_ASK_LIST } from './owner-ask.js';
import type { CoreGuide } from './types.js';

export const WHAT_IS_AN_ISSUE_GUIDE: CoreGuide = {
  slug: 'what-is-an-issue',
  audience: 'agent',
  title: 'What is an issue?',
  index: {
    gives: 'what is an issue, where a finding goes',
    when: 'you would file, close or park an issue',
  },
  summary:
    'An issue is one verifiable outcome: the four gates it must pass, when the work inside it becomes a separate issue, the places a finding goes (product through Feedback, a standalone technical defect on the debt ledger for Audit, an issue only for priority, handoff or independent tracking), where a note / question goes instead, and how to give a residual an owner.',
  version: 8,
  body: `## What is an issue?

An issue is **one verifiable outcome** — not a note, not a question, not a record of something already done, and not a step of someone's plan.

> An issue is one outcome with an owner, whose completion someone other than the author can verify.

**The work inside it is yours to shape.** One agent may carry the outcome end to end — investigate, fix, check, bring the fix to the integration mark — and splits and groups the steps internally: in its plan, its commits, its builders. A separate issue is filed only for one of three reasons: **priority** (a part must go ahead of, or wait behind, other work), **handoff** (another owner or another project takes it), or **independent tracking** (it must be seen and closed on its own). A step, a layer or a file set is none of those.

### The four gates — file it only if it passes all four

| # | Gate | Ask | If it fails |
|---|---|---|---|
| 1 | **Outcome** | When this is done, what *thing* exists or behaves differently? A diff, a merged branch, a changed config, a deleted file. | If "done" produces only TEXT — an answer, a note, a record — it is not an issue |
| 2 | **Executable** | Can whoever picks it up finish it with what the description says? | If step one is "someone must decide X", the decision is the blocker and the issue does not exist yet |
| 3 | **Verifiable exit** | Can a second person tell done from not-done by observing behaviour? | Clarify it first |
| 4 | **Owner + due signal** | Who will look at it, and what makes it speak up if forgotten? | No owner and no aging signal means filing it BURIES it |

Gate 4 is the one that gets skipped. \`draft\` means *not yet time to work on this* — never *not sure this is work*. A \`draft\` nobody owns and nothing ages is a write-only queue.

### Where it goes instead

| You have | It is | Put it |
|---|---|---|
| A session log or summary of what you did | a record | a handoff doc, or project memory |
| A note, learning, or convention | knowledge | \`POST /api/memory\` (durable business logic → repo \`docs/\`) |
| A decision inside the work — a tradeoff, a scope call, a choice between two designs | yours | make it, and record the choice, the options and why on the item it shapes; a reversible choice inside work a requirement already covers (layout, default column, wording, order) is decided on your recommendation and reported with the undo, never asked as a, b or c |
| A decision only a person owns — ${OWNER_ASK_LIST} | a question | a comment on the issue that raised it + \`needs_info\` (\`waitingKind: needs_decision\`) if it blocks that issue, asked once, with your recommendation |
| An audit or scan finding that names no work yet | an observation | memory; once it names work, it goes in its lane (below) |
| A fix you already made by hand | a record | move the status, capture the learning in memory |

### Where what you find goes

What you find while working is sorted by two questions. First: **does it add an expectation no requirement holds yet?** Yes is product; a choice inside work a requirement already covers is yours. Otherwise it is technical, and the second question is **does the fix you are making need it?**

| Place | What goes in it | Where it goes | Example |
|---|---|---|---|
| **Product** | a new expectation no requirement holds, and every idea, report or request from a user or the owner | Feedback (\`POST /api/projects/:id/feedback\`), then triage, a requirement, and only then an issue | a filter the export screen lacks, which you would add: Feedback of kind \`idea\`, never an issue you file |
| **Inside your fix** | a defect your fix needs, to bound its own impact or to prove itself | fixed there, declared under \`Extra fixes:\` | the unchecked input your new route would pass straight to the query |
| **Debt for Audit** | a technical defect that stands alone: a defect against an expectation that already exists, debt, code to simplify, a red check, contract typing, cleanup | the debt ledger, with its evidence (below). Never done inside the fix | a list query with no index on its filter column; a wrong label on a screen you are not changing |
| **An issue of its own** | a technical defect that must not wait for the cleanup window, or another owner must take | the technical backlog of its module (below), only for priority, handoff or independent tracking | a security hole, or a defect another project owns |

**A feature never starts as an issue an agent filed.** Core refuses an agent's \`feature\` issue that names no Feedback (\`FEATURE_ISSUE_NEEDS_REQUIREMENT\`) and names the path: Feedback first (the issue then names it as \`feedback: "FB-n"\` once it is triaged to issues), the requirement follows; any other issue with neither is a technical item, or it is in the wrong lane. A defect is technical only while the expectation it breaks is already agreed (a requirement, or the screen as it works today); a defect that asks to change what users expect is product.

**Whether a change is user-visible is the lead's or a reviewer's to say, never its builder's** (REQ-137 BC-1): \`PUT /api/issues/:id/user-visible\` with \`{ "userVisible": true|false }\` records it on the issue (unmarked reads null), and a run declared as the building role is refused \`USER_VISIBLE_BY_BUILDER\` with nothing written, as is a box call that names no run declared with a role (\`USER_VISIBLE_RUN_UNKNOWN\`: a box's credential is every run's on it, so the building run without the lease would pass as a person). \`GET /api/projects/:id/user-visible-share\` reads the bar: of the issues marked visible in 30 days, the share linked to a requirement (80%), naming the ones that are not. A requirement is wanted only for a change marked visible; one marked not goes straight to an issue.

#### Recording a standalone defect as debt

\`POST /api/projects/:id/debts\` with \`{ issue?, items: [{ kind, check?, where, detail, impact: { type, rating, reason } }] }\`: \`kind\` is \`red\` (a check that ended red, naming it in \`check\`), \`debt\` or \`simplify\`; \`where\` and \`detail\` carry the evidence; \`issue\` names the issue you were working when you saw it. The Audit's cleanup run reads the ledger and clears it (guide \`cleanup-audit\`). A defect recorded there is discharged; one only mentioned in a comment is not. Two are refused, and stay the issue's to fix: a red you rate high (\`CLEANUP_REFUSED\`), and anything on a project that turned fast delivery off (\`FAST_DELIVERY_OFF\`).

#### Filing a technical issue of its own

Only for priority, handoff or independent tracking, a technical item is an issue at \`draft\` (\`POST /api/projects/:id/issues\` with \`"status": "draft"\`, since a create with no status is admitted to \`open\` and dispatched) carrying:

- \`category\`: its kind, one of \`bug\`, \`security\`, \`performance\`, \`debt\` or \`contract\`;
- \`labels\`: its business module as the primary, \`[{ "labelId": "<module name>", "isPrimary": true }]\`; \`GET /api/projects/:id/labels\` lists the modules (\`kind: module\`);
- a \`description\` whose first line is \`Found in: <the issue or run you were working> — <evidence: the file, query, log line or measurement>\`, and, where you were working an issue, a \`relates\` edge onto it: \`relations: [{ "kind": "relates", "dependsOnId": "<its id>" }]\`.

Its age is when it was filed. Nothing else is asked: no requirement, no Feedback.

### Residuals — give each one an owner

A residual nobody owns is the failure: four stages once flagged the same data leak, each asked for a follow-up, none was filed, and the leak shipped. A pile of unowned \`draft\`s is the same failure in another shape.

So decide where each one goes:

1. **Your fix needs it**, to bound its impact or to prove itself → fix it, declared under \`Extra fixes:\` in your comment. A declared extra fix is authorized work, judged on merit. Cleanup the fix does not need is not this.
2. **It stands alone** → debt for the Audit, on the ledger with its evidence (above).
3. **It must not ship without other work** → a \`blocks\` edge onto the issue that would otherwise ship without it.
4. **It needs a decision only a person owns** (${OWNER_ASK_LIST}) → \`needs_info\` + \`waitingKind: needs_decision\` + \`reason\` when it blocks this issue, with your recommendation. Any other decision is yours: make it and record it.
5. **It is separate work** → its place, above: product-shaped → Feedback; technical and needing priority, a handoff or its own tracking → an issue of its own in its module's technical backlog, filed as above so someone can pick it up. Never a bare \`draft\` with no module, kind or evidence.

### When you find one that is not work — act on it, don't leave it

Finding a filed item that fails the gates is not someone else's job. You are the cheapest person to fix it, because you have just read it.

1. **Comment first** — which gate it fails, and where the content went (the memory entry, the proposals file, the issue it duplicates). A status move with no comment leaves the next reader unable to tell why.
2. **Then move it**: \`needs_info\` when a human owes you requirements and it could become real work; \`dropped\` when it is not work at all.
3. **Non-work leaves by \`dropped\`, never by \`closed\`.** \`closed\` says the issue's criteria were met in scope: the run holding it closes it from \`awaiting_release\` (\`NOT_THE_HOLDER\` for anyone else), or a release that claimed it does, always with its merge recorded (\`CLOSE_REQUIRES_SHIPPED\`). Whether its work is live is read from the release record, never from \`closed\`. On a project that declares no production environment that release is its recorded landing (\`POST /api/projects/:id/release-records\`): it is the agent's record in its own words, under the version it names or one Forge cuts, names the branch, says nothing was deployed, and keeps a commit only as evidence, never checked: its verdicts never refuse it, and each criterion is reported beside the record by the pass it stands on. \`dropped\` is terminal without the claim, and it expires this issue's outgoing \`blocks\` edges so nothing is left waiting on an issue that can never land.

Do not move it INTO \`draft\` — no move of yours puts an issue back there; only a run's end hands back a draft its holder took. \`dropped\` is the exit for something that turned out not to be work.

### Then read
Statuses, the four exits from \`draft\`, and the description contract: guide \`pipeline-and-issue-lifecycle\`. Which tool for which intent: guide \`agent-setup\`.

Public copy of this page, no auth required: \`GET /api/guides/what-is-an-issue.md\`.`,
};

export const WRITING_AN_ISSUE_GUIDE: CoreGuide = {
  slug: 'writing-an-issue',
  audience: 'agent',
  title: 'Writing an issue',
  index: { gives: 'how an issue body is written', when: 'you are drafting an issue' },
  summary:
    'One issue, one verifiable outcome; the three shapes an issue body takes and how to tell which one you are writing, the line a technical backlog item opens with, why technical detail is placed rather than deleted, and how to use a mermaid diagram or an attached HTML artifact instead of prose.',
  version: 5,
  body: `## Writing an issue

**Write one outcome.** An issue is one verifiable outcome, and the steps inside it — layers, files, builders — are its plan, not issues of their own. Write a second issue only where a part needs its own priority, goes to another owner, or must be tracked on its own (guide \`what-is-an-issue\`). The criteria you write say when the outcome is met in scope; that is when the issue closes, and what it cannot meet is moved out on the record first.

A reader must get the problem in about fifteen seconds. How you get them there depends on which of three things you are writing, so pick the shape FIRST — most of the unreadable issue bodies in this tracker are the wrong shape, not bad writing.

| You are writing | Shape | Required |
|---|---|---|
| **One symptom** with one cause — a missing focus ring, a rule to add, a slice already scoped elsewhere | Opening line, then **Evidence** | 2 blocks |
| **A problem** whose cost, spread or mechanism a reader will not guess | The six blocks below | 4 blocks + Evidence |
| **An epic or a design record** — locked decisions, tiers, and children only where a part needs its own priority, owner or tracking | The six blocks below, then a **Decisions** block kept intact | 4 blocks + Decisions + Evidence |

Do not inflate the first shape into the second. A diagram of *"tab to the toggle → no ring appears"* has two nodes and tells the reader nothing the title did not; a *Who it hurts* table with one row is a sentence in a costume. Both make the issue longer and no clearer, which is the one thing this format exists to prevent.

Do not compress the third shape into the second either. In an epic the locked decisions ARE the deliverable, and an agent that re-derives a rejected option has done the work twice. Summarise the problem in the four blocks, then keep every decision, its rejected alternatives and its sequencing under **Decisions**. The four blocks are for the reader deciding whether to care; **Decisions** is for whoever builds it.

**A technical backlog item is the first shape** — filed only for priority, handoff or independent tracking; a standalone defect otherwise goes on the debt ledger, not here — after one line saying where it was found: \`Found in: <the issue or run you were working> — <evidence>\`, with its kind as \`category\` and its module as its primary label (guide \`what-is-an-issue\`, *Two lanes*). Something that adds an expectation no requirement holds is not written here at all: it is Feedback first.

The six blocks, in this order. The last two appear only when they earn it.

| Block | Rule |
|---|---|
| **Opening line** | One or two sentences in a blockquote: what is wrong, and what it costs. Plain language — no function, table or file names. |
| **Who it hurts** | A table, at most four rows: *who · what they hit · how often or how wide*. If no row can be filled, this is probably not an issue — check the four gates in \`what-is-an-issue\`. |
| **Now → wanted** | Exactly one diagram, at most eight nodes. It replaces a paragraph; it never accompanies one. |
| **What to do** | At most six bullets, each an outcome someone can observe. Not function names. Where they are the criteria the work is judged by, they go on the record too (below). |
| **Waiting on a decision** | Only when genuinely blocked. State the question and what each answer costs. |
| **Evidence** | Always last. Every row carries *date · what was measured · source*. If it cannot be measured it is an opinion — cut it. |

### Criteria go on the record, not only in the description

A criteria list only in the description is no criterion: a verdict has nothing to attach to, and once the issue reaches \`awaiting_release\` its criteria are locked. Where you know them when you file, send them as \`acceptanceCriteria\`, numbered lines (\`1. …\`), on the create, or \`PUT /api/issues/:id/criteria\` after it; where you do not, the run that takes the issue writes them before it lands. A filing or a lease-take whose description holds a list under an *Acceptance criteria*, *Criteria*, *Outcome*, *Done when* or *What to do* heading while the issue has no criteria answers a \`criteria-list-in-description\` warning naming that door.

An issue drawn from a design a person gave names each element they asked for as its own criterion, as they see it on that design, and takes to the requirement first any element no requirement criterion states; "the rest of the design" stands for none of them, since what a list leaves out is never built or judged.

### Technical detail is placed, not deleted

\`file:line\`, column names, SQL, commit hashes, schema fields: these belong in **Evidence**, or in a comment. Never in the first four blocks.

This is a placement rule, not a ban. A verified constraint — *"this table has no \`started_at\` column"* — cost real work to establish, and whoever builds the thing still needs it. Its problem is standing in the reader's way, not existing.

### Diagrams

A fenced \`mermaid\` block renders as a diagram in issue descriptions, plans and comments. Prefer it over prose and over ASCII art: it is a few hundred characters, and an agent reading the issue through the API still understands it as text.

\`\`\`mermaid
flowchart LR
  A["Rebase finishes"] --> B{"Can the warning<br/>be cleared?"}
  B -->|no path exists| C["Still flagged stale"]
\`\`\`

### When mermaid is not enough

Attach a self-contained \`.html\` file. It renders inline as a sandboxed artifact, in issues and in comments alike.

Do NOT paste that HTML into the description. The description is truncated before it reaches an agent's prompt (8,000 characters by default), and a styled page is large enough on its own to push the real content past that limit — the agent then receives markup and loses the requirements. An attachment sits outside the prompt path, so it costs nothing.

### Comments

Same discipline, shorter. Lead with the outcome, put the trace underneath. A comment is the right home for detail the description should not carry — which is what makes the placement rule above affordable.`,
};

export const PIPELINE_AND_ISSUE_LIFECYCLE_GUIDE: CoreGuide = {
  slug: 'pipeline-and-issue-lifecycle',
  audience: 'agent',
  title: 'Pipeline & issue lifecycle',
  index: {
    gives: 'the ten statuses and their guards',
    when: 'you move an issue or read its status',
  },
  summary:
    "What belongs in a description, the ten statuses an issue moves through and the guard each move carries, the three marks an issue's work earns (met in scope, released, confirmed on the target environment), why a run's progress is its step and not a status, status-last discipline, why a park returns to the status it left, the three kinds of `needs_info`, and who owns which derived fields.",
  version: 20,
  doors: [
    'POST /api/issues/:id/transition',
    'POST /api/questions',
    'POST /api/issues/:id/dependencies',
    'POST /api/issues/:id/merge',
  ],
  body: `## Pipeline & issue lifecycle

### An issue is a unit of WORK — draft vs open
\`draft\` never dispatches; \`open\` admits the issue to the backlog, wakes the project's master, and is built in its next batch or wave. Creating a note-only issue at \`open\` is the single most common way to start unwanted work.

But \`draft\` is not a notepad either. Apply the test before you create anything: **an issue is work someone must do.** If nothing needs doing, it is not an issue — \`draft\` makes it invisible, not appropriate, and nobody ever opens the issue list looking for documentation. A note, learning, decision or record goes to project memory, \`POST /api/memory\` (durable business logic → repo \`docs/\`). Keep \`draft\` for follow-ups that need work later. Red flags: \`open-as-note\` AND \`draft-as-note\`.

### Working an issue directly, outside the pipeline
\`draft\` vs \`open\` is not the whole choice. Its holder takes a \`draft\` straight to \`in_progress\`, through the same issue-ready checklist as \`open\`, and it never stands where a pool can claim it. What you do with it is what makes a direct session cheap or expensive:

| You have | Do | Why |
|---|---|---|
| Finished the work entirely by hand; the pipeline has nothing left to do | claim it while \`draft\` (a lease in \`sessionContext.lease\`), move it straight to \`in_progress\`, mark merged, \`awaiting_release\`, then its release record, which closes it (with no production environment, \`POST /api/projects/:id/release-records\`); \`closed\` by hand only where no record closes it | Never through \`open\`: \`open\` wakes the project's masters (\`ws/master-wake.ts\`), and on a project whose policy dispatches on \`open\` it is theirs to take and build again. A release closes what it carries, and a close by hand before the record can leave it refused \`CLAIM_CONFLICT\`. Where no record closes it, close it while you hold it, its merge recorded, and each criterion it did not meet moved out in \`unmet\` on the close; a design-only one closes once its design revisions are approved |
| Started it yourself and are building it | \`in_progress\` holding a lease, from \`draft\` or \`open\` | \`in_progress\` is refused (\`NO_HOLDER\`) while nothing holds the issue, so a master cannot race an agent into the worktree you are in |
| Not started it; you want the project's agents to build it | \`open\` | The project's master takes it in its next pass |
| Decided against it; the work will not happen | \`dropped\` with a reason | Terminal, and does NOT stamp \`merged_at\` — this is the discard \`closed\` should not be used for |
| Looked at it, not doing it now | leave \`draft\` | Costs nothing, dispatches nothing |

How far the work got is never a status: it is \`workState\` — the run's \`step\` (triage, clarify, plan, design, build, test, release; a move into build, test or release asks the design check), the \`branch\` it builds on and the \`headSha\` it pushed. Write those with \`PATCH /api/issues/:id\` \`{ workState }\`.

### A status says WHO the issue waits on, never WHAT exists
Every status answers one question — whose move is next. It is declared per status in \`pipeline/status-assertions.ts\`, and a run's progress inside \`in_progress\` is its step on \`issue_work_state\`, not a rung of its own. So do not read a status as a promise that code was written, pushed or merged.

The evidence questions are answered by row fields instead, and you read them directly: \`merged_at\` (it landed), \`workState.branch\` (a branch exists), \`workState.headSha\` and the implementation handoff's \`commitSha\`. \`merged_at\` is caller-asserted rather than verified — the merge mark (\`POST /api/issues/:id/merge\`) writes what the caller says landed, and no transition writes it at all — so it is evidence of a claim, which is what an evidence field is.

**Three marks, kept apart.** An issue closes when its criteria are met in scope. Released, and confirmed on the target environment, are marks on the release — never issue statuses — so "is it live" is read from the release record (\`GET /api/projects/:id/releases\`), never from \`closed\`. An issue its holder closed waits for the next release as one at \`awaiting_release\` does: the release lists it on its roster, carries it as it stands at \`closed\`, and it reads released once that release has shipped. A criterion the issue cannot meet is moved out on the record before the close — to the next batch's issue, a new issue or the requirement — and the close names where each one went.

**\`closed\` means the criteria were met in scope, and \`dropped\` is the exit for everything else.** The run holding the issue closes it from \`awaiting_release\` (the \`closed\` row below), and before it does, it moves out on the record each criterion it did not meet: \`unmet\` on the move names each one and where it goes, \`{ "criterion": <n>, "to": { "issue": "<key>" } }\` for an issue the next batch works or a new issue filed for it, or \`{ "criterion": <n>, "to": "requirement" }\` for the requirement it serves, which holds it through the BC it traces. The close retires each one here, adds it to that issue, and names where each went; a criterion whose newest verdict is a fail, or one named with nowhere to go, is refused by name (\`CLOSE_CRITERION_UNPLACED\`). A close is refused (\`CLOSE_REQUIRES_SHIPPED\`) while the issue carries no \`merged_at\`, and the database refuses the same TRANSITION whatever route it took: \`trg_issues_closed_means_merged\` names the issue and the rule on any UPDATE moving a row into \`closed\` with no claim, on any INSERT creating one there, and on any write clearing the claim from under a row already standing there — raw SQL included. **The rule governs the transition and not the state**, so rows closed before it landed keep what they hold: they still read \`closed\` with no \`merged_at\`, they are still writable, and migration \`0304_closed_means_shipped\` counted them in a \`NOTICE\` when it ran rather than deciding for them. Whoever owns such a row marks it merged where the work landed, or moves it to \`dropped\` where it did not, and no sweep decides them by rule. Use \`dropped\` for anything discarded: a note, a question, a duplicate, something already done. Where the work DID land outside the pipeline, claim it first with \`POST /api/issues/:id/merge\`. **Whether the work is done is the agent's call** (owner, 2026-11-05): the mark refuses no evidence it lacks — no commit, branch, handoff, target or landing of the project's shape is asked — and records what it names, as named, with who said it and the run that held the issue: \`commit\`, \`target\`, \`landing\` (a live URL, docs store, CMS entry or storefront resource), \`artifacts\`, a \`liveReading\` (\`{ url, status }\`), a \`note\`, on any project; a mark naming none of \`commit\`, \`landing\` or \`artifacts\` says so and names the bodies that would, and the next mark naming one amends it in place, while a mark whose commit claim stands is written over only by a commit the repository holds as this issue's, at any status and closed included, keeping its time; an observed mark is never written over (\`MARK_ALREADY_STANDS\`). A commit it names is read against the repository and what that finds is recorded on the mark as a reading, never a refusal; a commit the repository answers it does not hold is left out of the release sweep while it is the issue's only landing, its hold naming the route. Input of the wrong shape — a malformed sha, an unknown field, an artifact missing a key — is still refused by name at its path. **Recording a landing moves no status, and the mark is the one landing verb**: the mark (or the host's merge webhook) records the merge and nothing else. \`awaiting_release\` is the status that follows a mark that stands, entered by the move the holder makes after it and by no route without one (\`MERGE_NOT_RECORDED\`); it is not a second way to land or to park work. No verdict is asked there, since verdicts are judged on the release that carries the work. \`awaiting_release\` and \`closed\` rest on the mark existing, whatever it names and whatever the project's shape.

One thing about \`dropped\` is worth knowing before you reach for it: **it releases the dependents it was holding, and you do not retract their edges by hand.** \`issues/drop-cascade.ts\` expires this issue's outgoing \`blocks\` edges inside the same transaction that moves the status, and names the dependents it freed back to you, so a rollback takes the expiry with it. \`closed\` claims the outcome was met, \`dropped\` claims only that it will not happen, and neither leaves an issue waiting on something that can never land.

### The status set, and it is closed

Ten statuses. Every move below is enforced by \`issues/apply-transition.ts\`, and every guard refuses by name (\`issues/transition-guards.ts\`).

\`\`\`
draft ─▶ open ─▶ in_progress ─▶ approved ─▶ in_progress ─▶ awaiting_release ─▶ closed
  │       ▲         │  (steps: triage · clarify · plan · build · test)     │  (step: release)  │
  │     reopen ◀────┴──────────────────────────────────────────────────────┴───────────────────┘
  └─▶ dropped
needs_info / on_hold: entered from open, reopen, in_progress, approved, awaiting_release; left back to that status
\`\`\`

| Status | Waits on | Guard on the way in |
|---|---|---|
| \`draft\` | its admitter, to admit it, or its holder, to take it | filed here; re-entered only when a run that took it from here ends (\`handed.back\`). Its holder takes it straight to \`in_progress\` through the same checklist as \`open\` (\`NOT_THE_HOLDER\`, \`NO_HOLDER\`). Every issue is born here: one asked for at \`open\` is admitted right after, by the move below, and stays here naming each gap in the create's \`admission\` where that move is refused |
| \`open\` | a master, to take it | where the project document's \`approvals.admit\` is on, \`issues.admit\`, to file an issue here or promote a \`draft\` (\`PERMISSION_FORBIDDEN\`), which admin holds by role and a member or an agent's membership only where the project's grant names it; off (the default), \`project.write\`, and the checklist decides. A \`draft\` opens only through the issue-ready checklist; outside strict it asks only a title, a description and a kind, and under strict: an agreed requirement at the revision its plan names, else its current one (no plan is asked: the run writes it, and the move into build asks for it, \`PLAN_REQUIRED\`), criteria each traced to a BC of it, the design it builds or none (each read from the issue), and hotfix obligations, assumed when not sent in \`answers\`; a gap is \`CHECKLIST_INCOMPLETE\` on \`/answers/<question>\`, and \`GET /api/issues/:id/checklist\` reads the form, the input and where it stands |
| \`reopen\` | a master, to take it again | a reason (\`TRANSITION_REASON_REQUIRED\`); from \`awaiting_release\` or \`closed\`; a reopen for a defect also names \`cause\` and \`evidence\` (below) |
| \`in_progress\` | the run holding it; its step is the progress | something holds it — a lease or a run (\`NO_HOLDER\`); from \`open\`, \`reopen\` or \`approved\`, no live \`blocks\` edge from an unsettled blocker (\`ISSUE_BLOCKED\`), no contract wait an approved version has not settled (\`CONTRACT_WAIT_UNSETTLED\`), and no new pattern awaiting its reviewer (\`PATTERN_REVIEW_PENDING\`) — the same refusals meet a lease, a run session or a pool job taken over it |
| \`approved\` | a master; the next run goes straight to build | plan and criteria written (\`PLAN_REQUIRED\`), and, where the project document sets \`plan.approval.required\`, made by a holder of \`plans.approve\` (\`PERMISSION_FORBIDDEN\`); where gate \`plan_approval\` is enforced, the work enters build only after this move follows the plan's last write (\`PLAN_APPROVAL_PENDING\`) |
| \`needs_info\` | a person, to answer or decide; the master, to supply or to follow another issue | the question as \`reason\` and its \`waitingKind\` (\`needs_answer\`, \`needs_decision\`, \`needs_resource\`) |
| \`on_hold\` | the person who paused it | a reason |
| \`awaiting_release\` | the run holding it, to close it once its criteria are met in scope; else the release (a holder of \`releases.approve\`, where nothing releases automatically) | the move that follows the merge mark, made by the run holding it and never a landing of its own: the merge recorded (\`MERGE_NOT_RECORDED\`) as more than a design approval's stamp, which no release carries (\`MERGE_DESIGN_ONLY\`: mark the code's commit, or close a design-only issue through \`design_delivered\`), at least one live criterion on the issue (\`AWAITING_RELEASE_NO_CRITERIA\`: write them with \`PUT /api/issues/:id/criteria\`; an adoption-only issue needs none), no new pattern awaiting its reviewer and no returned one the issue has not answered (\`PATTERN_REVIEW_PENDING\`, \`PATTERN_RETURNED\`; and each approved one's catalog page in the change the merge mark names, \`PATTERN_ENTRY_MISSING\`), and no verdict: verdicts are judged on the release that carries the work, and a failing one reopens the issue |
| \`closed\` | nobody | its criteria met in scope: from \`awaiting_release\` by the run holding it, or a holder of \`releases.approve\` or \`project.admin\` (\`NOT_THE_HOLDER\`), over its recorded release note, \`Skip\` included (\`CLOSE_RELEASE_NOTE_MISSING\`), each criterion it did not meet moved out first (\`CLOSE_CRITERION_UNPLACED\`), or by a release that claimed the issue — a finished release batch, a recorded release, or on a project with no production environment its recorded landing — never over a live criterion whose newest verdict is a fail this round (\`CLOSE_CRITERION_UNPLACED\`: the issue stays at \`awaiting_release\`, named in the release's \`failed\`) — always with its merge recorded (\`CLOSE_REQUIRES_SHIPPED\`). Whether its work is live is the release record's to say, never this status's; or, from any live status but a park (\`needs_info\`, \`on_hold\` return first), an issue whose only deliverable is a design, once every design revision it delivers is approved (\`DESIGN_NOT_DELIVERED\`): its approved design is its landing, and no release carries it; and, from \`awaiting_release\` without a release, an issue marked on an adoption record (\`adoptions\`) while that record holds; and, from \`draft\`, an issue filed for a merge its project owed a filing for and marked at that merge, once the shipped-in record puts it on a shipped release whose commit contains the merge (\`filing_released\`: \`CLOSE_ONLY_BY_RELEASE\` until then) |
| \`dropped\` | nobody | a reason (\`VOID_REASON_REQUIRED\`) |

**Policy guards follow the project's gate profile** (REQ-76): every guard above that is not the kernel
— the checklist, the person gates, the plan approval, design, pattern, contract and scope holds, the
merge check and review — is a gate the project's profile sets to enforce, advise (the move passes,
each gap recorded as advice on it) or off: strict enforces every one, standard is the table above
with each keyed gate following its own setting, yolo lets agents act first. \`GET /api/gates\` lists
each gate, what it refuses and its default per profile; \`GET /api/projects/:id/gates\` reads a
project's, and \`PUT\` it with \`{ baseRevision, profile, overrides, reason }\` (project.admin) changes
it, recorded with who and why. A refusal a gate makes names the gate, the profile and the key that
relaxes it. The kernel holds under every profile: \`NO_HOLDER\`, \`NOT_THE_HOLDER\`,
\`MERGE_NOT_RECORDED\`, \`CLOSE_CRITERION_UNPLACED\` and \`CLOSE_REQUIRES_SHIPPED\` are never relaxed. A
failed deploy raises a yolo project to standard, and only a holder of \`gates.lower\` lowers
it again (\`GATE_PROFILE_RAISED\`). Where \`issue_before_code\` is off (yolo) a merge onto the base branch naming
no issue files nothing: the master is owed its filing, listed on its pass for 14 days. It files the issue
and marks it merged at that merge's commit, which the mark takes as the landing of that one issue though
the commit names none, after the 14 days too; a commit declaring another issue is never this one's.
Once a release has shipped that merge, \`POST /api/projects/:id/shipped-in-records\` naming that
release closes the issue from \`draft\`, where the release's commit contains the merge.

**Leaving a park returns to the status it left**, which \`issue_work_state.left_status\` records on the way in — never a guess, and not always \`open\`. That return is the park's own edge: the guard of the status it returns to is not asked again, because it was met when that status was first entered. A park taken at \`awaiting_release\` goes back to \`awaiting_release\`; an answered \`needs_info\` question returns the issue there too (\`pipeline/answer-resume.ts\`). A park that predates the record (migration 0346 found no history to read it from) carries no left status, and a person names where it resumes.

**A failed check goes to \`reopen\`, from \`awaiting_release\` or \`closed\`.** Inside \`in_progress\` a failed test is not a status at all: the run goes back to its build step.

**A requirement-level fail's reopen goes back the way it came.** An issue a fail recorded at the requirement sent to \`reopen\` moves straight back to the status it was reopened from, \`awaiting_release\` or \`closed\`, with \`POST /api/issues/:id/transition\`, once that fail is routed past it: its own criteria tracing the BC all pass, read as they stood at its landing, and another issue owns what the BC lacks. The move posts the note an issue the fail stays on gets, and the verdicts the reopen voided count again. Any other reopen is refused \`REOPEN_NOT_BY_REQUIREMENT_FAIL\`, the other landed status \`ILLEGAL_TRANSITION\` naming the one it came from, a criterion of its own that does not pass \`REOPEN_CRITERIA_NOT_PASSING\` naming it, and a fail no other issue owns \`REOPEN_FAIL_UNOWNED\`: each of those is worked from \`reopen\`.

**The legacy statuses.** \`confirmed\`, \`clarified\`, \`developed\`, \`testing\`, \`tested\`, \`releasing\` and \`waiting\` are not statuses: the first six were steps of a run written as statuses, which is how an issue came to rest at \`developed\` with no owner of the next move, and \`waiting\` folded into \`needs_info\` with its kind kept. Every door refuses each by name and maps none: a move, a list filter or a search filter naming one answers 422 \`ISSUE_STATUS_LEGACY\`, each refusal carrying \`received\` and \`validStatuses\`. A run's progress inside a status is \`workState.step\`.

### What is enforced
Every move not in the table above is refused with \`ILLEGAL_TRANSITION\`, naming the moves that are legal from where the issue stands. One move is a recovery rather than a claim: an \`in_progress\` issue that nothing holds any more — its run ended without moving it, or a judge that is not its builder failed a criterion and let go — is handed back to \`open\`, \`approved\` or \`reopen\`, the status its run took it from (the recovery edges of \`@forge/contracts/issue-machine:ISSUE_MACHINE\`, drawn in revision 8), and only while nothing holds it. The kernel makes it on its own whenever a run session ends, whatever its outcome; a person, a master or a judge makes it explicitly with \`recovery: true\` in the \`POST /api/issues/:id/transition\` body, sending a failed verdict back to \`reopen\` with the failed criteria as the reason. A person's hand-back to \`open\` or \`approved\` carries why as \`reason\` too, posted on the issue, and is refused \`TRANSITION_REASON_REQUIRED\` without it. The reconciler's wedge net moves none: an \`in_progress\` issue nothing holds stays where it stands, told once on the issue, and the project's master is woken. One whose merge for this round stands is owed its move to \`awaiting_release\` (\`pipeline/reconciler.ts:leaveLandedWork\`); any other is the master's to hand back, hold at \`on_hold\` or carry on (\`pipeline/reconciler.ts:leaveUnheldWork\`). Anywhere else \`recovery\` is refused \`ILLEGAL_TRANSITION\` by name. Today nothing closes a code issue but a release, so a release batch is where a missing \`releaseNotes\` is answered, at the claim: refused with \`RELEASE_RECORD_MISSING\` on a strict project, drafted from the issue's title on any other. \`dropped\` has no exit: reopening a dropped issue would carry \`merged_at\` NULL into an issue that then ships, so re-filing is the correct move.

Reason from the refusal, never from the shape of the ladder: each one names what was missing and the move that is legal.

### The description is a requirements contract, not an implementation script
A description is the one context channel every downstream step trusts without re-verifying, so what you put in it decides whether plan and code explore the repo or just obey a stale snapshot.

**Belongs** — the stable half, owned by the requester: the outcome and who it serves; business and domain rules; invariants stated as behaviour; what the user must see when it fails; explicit out-of-scope; acceptance criteria as observable outcomes; external-system facts the repo cannot know (a vendor API's required call order) — labelled as unverified reference material, not as instructions.

**Does not belong** — the volatile half, owned by plan and code reading the live repo: which files or components to touch; endpoint-by-endpoint call scripts and internal sequencing; "follow the pattern at <path>"; assertions about the current implementation state (these go stale fastest and do the most damage); anything that pre-decides a design that the plan step exists to decide on a staged project, and the driver's planning phase on an autonomous one.

Two rules follow, both enforced at triage:
- **Never promote a description's implementation claim to a verified fact.** Either check it against the live repo in this run and say you did, or record it as "claimed by author, unverified". Writing "(verified: …)" without checking costs a whole downstream run.
- **When a prescriptive description arrives anyway** — common, humans paste vendor docs and audit output — DEMOTE it, don't delete it. Move the prose under "Reference material from the author — UNVERIFIED, verify against the repo before relying on it" and keep the requirement/AC section authoritative. Don't silently trust it; don't throw away genuine third-party knowledge either.

### Status is always the last action
Within a pipeline step: do your real work, post your findings/decision comment, write your handoff — status transition comes **last**, after all of that. The next step only picks the issue up once status has actually moved, so setting it early (before the comment lands) means the next step can start reading a half-written record.

### The parks, reachable from every live status
\`needs_info\` (a person must answer, decide or supply something) and \`on_hold\` (a deliberate pause) are entered from \`open\`, \`reopen\`, \`in_progress\`, \`approved\` and \`awaiting_release\` — set one the moment the condition is true rather than forcing a step that can't succeed. \`on_hold\` specifically means "active work, paused on purpose" — don't use it to park work that never started (leave that at \`draft\`) and don't use it to survive a mechanical crash (the system already reverts and retries those automatically). **It is also the door that keeps a merged issue out of the automatic release.** The sweep cuts every issue waiting at \`awaiting_release\` and no other; there is no "staging-only" mark core reads, and \`release_holds\` is the sweep's own record of why it declined a row, never a mark a person writes. Work that is to stay on staging is parked \`on_hold\` with a reason naming it (\`POST /api/issues/:id/transition\`, \`toStatus: "on_hold"\`), which takes it off the roster; leaving the park returns it to \`awaiting_release\` and the next cut carries it.

### Leaving a park goes back where it came from
Leaving costs nothing beyond naming the status the park left — \`issue_work_state.left_status\` — or crossing to the other park, or \`dropped\`. Any other target is refused with \`ILLEGAL_TRANSITION\` naming the one it returns to. If you set it back and no job appears, that is a real fault (a stuck runner, a held job, a blocking dependency), not a rule — read \`pipelineHealth.waitingOn\`.

### Unblocked work never sits 12 hours, and an answer ends its park
An issue nothing blocks and no person owes an answer on, with no status move and no comment for 12 hours, is stale: \`GET /api/projects/:id/issues/stale\` lists each with its hours and who holds it, and the project's master reads them on its owed line, since a stale issue is its to move: take it, hand it back, hold it with the reason, or ask its run for progress. At 24 hours the owner is told, one line per issue. A comment on the issue or a move restarts the clock, so say what you did there as you work rather than at the end. A park does not end by itself when its answer lands in a comment or a room ruling an agent relayed: the master's owed line names such a park with its open question, and the agent that relays a ruling answers the question (\`POST /api/questions/:id/answer\`, with \`note\`) in the same breath as it comments, which returns the park to the status it left. An answer always returns the park to the status it left unless it says otherwise: where the ruling is "keep it parked, the condition is not met", answer with \`stillWaits: { reason }\` (\`blockedBy\` where an issue is what it waits on), which leaves the issue at \`needs_info\`, off the master's owed line and the stall nudge until the condition is met. A comment that lands on such a park puts it on the owed line again, with no question to answer: the master returns it with a move (\`POST /api/issues/:id/transition\`, \`reason\` naming the comment) where the comment meets the condition. A decision with an \`until\` date keeps a park off the line until that date.

### \`needs_info\` says what it is stopped on
**A human is needed.** Only an agent or a human ever writes it — no failure path, no gate, nothing in core. Three kinds, and the kind is REQUIRED (\`WAITING_KIND_REQUIRED\`); core never guesses it:

| Kind | What it means | What unblocks it |
|---|---|---|
| \`needs_answer\` | a question about the requirements | the answer |
| \`needs_decision\` | a person must decide what only a person owns (${OWNER_ASK_LIST}); and, as a separate case, an approval the project's policy keeps for a person | the decision |
| \`needs_resource\` | something the agent cannot create (a test account, credentials, third-party data): its question asks the project's master, who gets it, never a person's Needs you; so does a park whose \`needs\` names another issue not yet landed (one landed, closed or dropped is a reference, and the wait stays its kind's) | the resource |

A resource only the orchestrator or the operator account can grant (a database role, a production credential, access outside the project) is not the master's to get: name the orchestrator in \`needs\`, and the question stands in Needs you, where the orchestrator reads it, instead of in the master's own list, which cannot grant it.

A plan awaiting a person's approval, where the project's policy asks one, is \`needs_decision\`. A tradeoff or a scope call inside agreed work is not: the agent decides it and records the choice on the item it shapes. These were the old \`waiting\` park's kinds; \`waiting\` folded into \`needs_info\` with its kind kept.

**Waiting on another issue is not \`needs_info\`.** Ordering between issues is a \`blocks\` edge, the waiting issue left where it is and no person asked anything: \`needs_info\` reads on every board as a person owing an answer, so it is only for an act a person owes. Another project's work is a contract wait on its version, \`POST /api/issues/:id/contract-waits { contract, minVersion, reason?, dueAt? }\`, never an edge to its issue.

**A step that cannot RUN is not \`needs_info\`.** No runner, provider quota, project budget, retries spent — the JOB is \`held\` and the issue stays where it is. \`pipelineHealth.waitingOn.reason = 'job_held'\` names the condition, and nothing is being asked of you: a capacity hold resumes itself when capacity returns.

### \`needs_info\` is a question, and a question has an answer box

It takes \`reason\` (why the work stopped), \`waitingKind\` (what it is stopped on) and \`needs\` (what a person must supply for it to start again) — two of them are not the same sentence — and, when the park waits on one fact, the wait that fact settles: a design approval, this issue's own merge mark, or a business question \`about\` a requirement. Which field says each, and what each is refused: the transition and question cards beneath this guide. The answer's \`parkQuestion\` says who its question is owed by (\`owedBy\`) and why (\`because\`).

**Naming who owes it.** A park for an answer or a decision one person owes names them with \`askedOf\` (their user id, a member of the project, read from \`GET /api/projects/<id>/members\`): the question then stands in that person's Needs you, the waits list, the morning reminder and the owner-wait hand-over alone, and no other member is asked. A ruling that a person is not to be asked (an owner's word that Tuyen decides, not him) is why to name the one who is. Leave \`askedOf\` out and every member who may write is asked, as before; any writer can still answer. A non-member is \`QUESTION_ASKED_OF_NOT_MEMBER\`, and it is refused beside \`awaitsMerge\` or \`awaitsDesign\`, whose own fact answers the park.

**Naming whom it waits on.** Say the party in \`waitsOn\` (\`owner\`, \`ba\`, \`master\`, \`peer\` or \`person\`), with \`who\` for the name a person reads: only \`owner\` stands in the owner's Needs you, the rest are asked of the master or a peer, whatever \`needs\` says. A BA, a designer, a customer or Tuyen is \`ba\` or \`person\`. Left out, \`needs\` is read for the party, which is a guess: the question's \`because\` says it was read, and from which word. An unknown party is refused with the valid ones.

**Re-pointing a park.** An issue at \`needs_info\` waiting on one design, or mark, that now waits on another is moved to \`needs_info\` again with \`reason\` and the \`awaitsDesign\` (or \`awaitsMerge\`) it waits on now. No status moves: the questions the park asked are withdrawn naming the new wait, the new wait's are asked, and the answer says what it withdrew and asked (\`repointed\`). Naming exactly what the park already waits on is \`NO_OP\`.

**Re-kinding a park.** A park whose kind of wait changed — a decision settled, and it now waits on a resource — is moved to \`needs_info\` again with \`reason\` and the \`waitingKind\` it is now, and with \`needs\`, \`about\`, \`awaitsDesign\` or \`awaitsMerge\` as entering a park takes them. No status moves: the questions the park asked, answered or not, stop counting, the open ones withdrawn naming the new wait, its new question is asked, and every reader reads the new kind (\`repointed\` says what was withdrawn and asked). The kind the park already is, naming no other wait, is \`NO_OP\`.

\`needs\` mints a free-text question in the SAME transaction as the status write and the reason comment, so a park either carries its question or does not commit. **That question is the only thing a person can answer.** Omitting \`needs\` does not skip the question: it mints one saying the run did not say what would settle this, which is true and is a worse thing to have said — unless a question blocked on a person is already open on the issue, which is then the question the park waits on, and nothing is asked twice. A park naming \`about\` always asks its own.

Write it as the ask, not as the reason again. *"Choose: (a) accept the landed part and close with criterion 35 recorded as failing, or (b) keep this open and the turn runner is its remaining work"* is answerable. *"blocked on a decision"* is the reason wearing the ask's clothes.

**Who answers, and how.** At \`POST /api/questions/:id/answer { text | optionId, round, note? }\`, or a person on the issue page or in the project's chat room. An agent's token (an agent account's own, or a paired box's) answers a question owed to a master or a peer, and any question a person was asked that the agent may decide, with its reason in \`note\`, recorded as an agent's (\`QUESTION_AGENT_REASON_REQUIRED\` without one); a question marked serious on a \`strict\` project stays a person's (\`QUESTION_OWED_BY_PERSON\`) unless the person already decided it in a room and a master recorded the decision (\`support/room-decisions\`): the agent's answer then carries \`source: { decision }\`, the decision's id, and the question settles with the answer recording the decision and who decided it (\`QUESTION_SOURCE_UNKNOWN\`, \`QUESTION_SOURCE_ELSEWHERE\` or \`QUESTION_SOURCE_SUPERSEDED\` where it is not one of the item's standing decisions; \`QUESTION_SOURCE_NOT_PERSON\` where its \`by\` is no human member of the project or its organisation nor a decider its rulings declare; \`QUESTION_SOURCE_NOT_ABOUT\` where it was not recorded with \`question: <this question's id>\`; a relayed permission prompt takes none). So does one asked with \`rule\`: the slug of the project's own rule that names the person's act, which admits an agent's ask of a person on any profile (\`QUESTION_RULE_UNKNOWN\` where the slug is no live rule of the project). A person's own token (one they minted, or the MCP client they signed in) answers a question a person owes, and a token core handed to act for someone (a turn's) answers none. \`round\` is required because an answer binds to the round that was shown. Then, in order: a live session is sent the answer on stdin; a box that registered a waiter reads it back itself and nothing is dispatched; otherwise the issue moves back to the status the park left, with the answer on the record. **An answer that settles the park and an answer that keeps it parked are different acts.** Add \`stillWaits: { reason, blockedBy?, waitsOn? }\` to say the condition the park waited on is still unmet, with \`waitsOn\` (\`owner\`, \`ba\`, \`person\`, \`peer\` or \`master\`) saying whom: anything but \`master\` is a person's or a peer's wait, which the master does not resume and its stale line leaves (left out, \`reason\` is read for a named person): the issue stays at \`needs_info\` with the hold on the answered round, and neither the master's owed line nor the project's stall counts it; the answer that comes once the condition is met carries no \`stillWaits\` and returns the park. \`stillWaits\` is refused by name on a question whose issue is not parked (\`QUESTION_HOLD_NOT_PARKED\`) and on a \`blockedBy\` already closed or dropped (\`QUESTION_HOLD_BLOCKER_DONE\`).

**The mint is gated on agency, not on the field.** A park by a person mints nothing — they stopped their own work and own their own resume. Only an agent-held credential (an agent account or a paired device) mints, so a \`needs\` sent by a human-owned token reaches no reader.

### Stopping the pipeline costs you a written reason
\`needs_info\`, \`on_hold\`, \`reopen\` and \`dropped\` are **rejected without a \`reason\`** (422). Pass it as \`reason\` in the \`POST /api/issues/:id/transition\` body; it is posted as a comment before the status flips, so it cannot go missing afterwards. \`reason\` is the only field that carries it: \`note\` is not a transition field, and like every key the body does not take it is refused \`TRANSITION_FIELD_UNKNOWN\`, naming it and the fields the body takes. \`waitingKind\` is REFUSED on every target but \`needs_info\` (422 \`WAITING_KIND_NOT_APPLICABLE\`) — no other target takes it, so put the ask in \`reason\`.

**A reopen for a defect names it.** Reopening an issue for a defect found in its work — live on the served build, in a screenshot, in a verdict — send \`cause: "defect"\` and \`evidence\` beside \`reason\`: \`{"toStatus":"reopen","reason":"…","cause":"defect","evidence":{"liveRead":"<what you read, where, and what it showed>"}}\`, or \`{"verdictId":"<uuid>"}\` for a verdict on the issue, or \`{"attachmentId":"<uuid>"}\` for an attachment on it or one of its comments. That reopen is a defect stall on the issue: its next merge mark ends it, and the release that ships the issue counts it under Defect. Forge reads the cause from that field alone, never from the reason's words, so a reopen without it is a plain reopen and is counted nowhere. \`cause: "defect"\` without \`evidence\` is refused \`DEFECT_EVIDENCE_REQUIRED\`, \`evidence\` without the cause \`DEFECT_CAUSE_REQUIRED\`, evidence in another shape \`DEFECT_EVIDENCE_SHAPE\`, a verdict or attachment that is not on the issue \`DEFECT_EVIDENCE_NOT_FOUND\`, and either field on a move to any status but \`reopen\` \`CAUSE_NOT_APPLICABLE\`. A failing verdict's own reopen starts its stall itself and needs neither.

Entering a park costs a sentence; leaving one costs nothing. That asymmetry is deliberate.

Write the reason for the person who will read it, not for the audit trail. "blocked" is not a reason. "Need a Stripe test account with 3DS enabled — I cannot create one, and the checkout AC cannot be walked without it" is: it says what is needed, why the agent cannot get it, and what it unblocks.

There is no cap on how many times an issue may be reopened — the stop signal is judgement, not arithmetic: ~5 rounds with no movement means the approach must change (reread the cause, narrow the reproduction, bring in a reviewer or specialist where the kind of work needs one), while 5 rounds each making progress is normal work. A stuck fix is a person's only where what is missing is a decision or a resource only a person owns.

### \`merged_at\` is written deliberately, and by nothing else
Three things write it: \`POST /api/issues/:id/merge\`, which is a claim you make, an observed merge of a pull request Forge has projected, and the approval of a workflow design revision, which records the revision as the landing of the issue it was drawn under (on a project whose work lands outside git it re-points a landing somebody's word wrote, never a merge Forge observed, and never the mark of an issue already \`closed\` or \`dropped\`) — unless that issue is linked as the build of a workflow, where the build is the deliverable and the approval is a notice on the issue, never its mark. No transition stamps it as a side effect — closing once did and no longer does, and the \`mergeStates.baseBranch\` rule that once stamped it on the way out of a state was removed before that. \`DELETE /api/issues/:id/merge\` clears a claim you made wrongly; it is not a step anything routine owes, and it is refused on a \`closed\` issue — a close stands on its mark, so reopen it first and take \`dropped\` from there where the work never landed. Where a \`closed\` issue's mark holds the wrong commit — another issue's merge misread it as its own — \`POST /api/issues/:id/merge/correction\` with \`{ commit, reason, misread?, landedAt? }\` replaces it with the whole sha that really landed it, and when: the status never moves, and the correction is written on the issue's history with the commit it replaced. It is refused on an issue that is not \`closed\` (\`CORRECTION_REQUIRES_CLOSED\`, use the unmark and mark there), on a commit that is not a whole sha (\`COMMIT_NOT_WHOLE\`) and without a reason (\`CORRECTION_REASON_MISSING\`).

### Derived fields you don't hand-set
- \`plan\` — written by the **plan** step. A reporter who pre-fills it deletes that step's reason to exist, and risks a plan agent trusting it instead of exploring. Red flag: \`plan-by-hand\`.
- \`acceptanceCriteria\` — the criteria on the record, numbered lines (\`1. …\`). A filer who knows them files them here, and the run that takes an issue with none writes them before it lands: a list only in \`description\` prose is no criterion, and no verdict can attach to it (guide \`writing-an-issue\`).
- \`merged_at\` — you (or your step) stamp this one explicitly when you merge to the base branch and then park at a manual gate; everything else about pipeline status is either the ladder you're walking or a bounce state above. It is **the marker's word**: core refuses no mark for the evidence it lacks and only reads a commit it names as a reading — so before stamping it, confirm the work is there (the commit reachable from the target branch, or the live page showing the change), name what you checked, and never read someone else's \`merged_at\` as proof a merge happened.

When you report an issue, fill \`title\`, \`description\`, \`priority\`, \`category\`, and \`acceptanceCriteria\` where you already know them — and leave the rest to the pipeline. An agent's own finding goes to its place first: product through Feedback, a standalone technical defect on the debt ledger for the Audit, and an issue in its module's backlog only for priority, a handoff or independent tracking (guide \`what-is-an-issue\`).

### A crash is not a reason to hold
If your job fails mechanically (process crash, non-zero exit), the system itself retries the job with a retry budget and leaves the issue where it is — you never need to (and shouldn't) set \`on_hold\` to paper over that.`,
};
