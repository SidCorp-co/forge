import { REASON_TEXT_MAX } from '@forge/contracts/reason-text';
import { BREAKDOWN_SLA_WORKING_DAYS } from '@forge/contracts/requirements';
import {
  BREAKDOWN_ISSUE_DEFAULTS,
  SUGGESTION_MAX_OPEN_PER_TARGET,
  SUGGESTION_PURGE_PAYLOAD_AFTER_DAYS,
  SUGGESTION_STALE_AFTER_DAYS,
} from '@forge/contracts/suggestions';
import { guideRef } from './guide-ref.js';
import type { CoreGuide } from './types.js';

export const SUGGESTIONS_GUIDE: CoreGuide = {
  slug: 'suggestions',
  audience: 'agent',
  title: 'Suggestions: propose, and let an approver decide',
  index: {
    gives: 'what you write instead of a decided edit',
    when: 'you may not change a requirement or item',
  },
  summary:
    'What an agent writes instead of changing a requirement, an issue or a feedback item it may not decide: the seven kinds and their targets, the base revision a suggestion is checked against twice, the open-queue cap, who accepts, and what accepting each kind writes.',
  version: 3,
  body: `## Suggestions: propose, and let an approver decide

A suggestion is a proposed change that waits on a decision instead of changing anything. An agent, the
BA assistant or a person writes one; a holder of \`suggestions.approve\` on the project accepts or rejects it; its
effect is written in the accept's own transaction and points back at it. The door is
\`/api/projects/:id/suggestions\` (\`POST\` writes, \`GET\` lists) and
\`…/suggestions/:sid/accept|reject|revise|withdraw\`.

### The kinds, and what each targets
| Kind | Target | Accepting it writes |
|---|---|---|
| \`revision_diff\` | a requirement | a new revision on that requirement (or, built on its open draft or proposed revision, that revision rewritten), authored by the producer and **proposed** by whoever accepts the suggestion (the accept is its propose); never a current one, so the requirement's own accept, which re-baselines it, still follows |
| \`requirement_draft\` | an issue, or an approved journey design (a first requirement) | a new requirement at revision 1, a draft; on a journey it is linked to that design and the approved \`designs\` it names. A design not approved is \`SUGGESTION_DESIGN_NOT_APPROVED\`, one the project lacks \`SUGGESTION_DESIGN_UNKNOWN\`, and a second on a journey \`SUGGESTION_JOURNEY_SUGGESTED\` |
| \`breakdown\` | a requirement | every proposed issue, filed at **draft** with its complexity, priority and category, linked to the requirement, traced to its BCs, edged by \`blockedBy\`, linked as the build of the pinned design it builds and waiting on each provider version its \`contractWaits\` names, in one transaction; each is then admitted to \`open\` where its issue-ready checklist is complete and stays at draft where not, the build gate holds each until its design is approved, and a wait holds it until a version at or above it is approved |
| \`triage\` | an issue | the issue's priority, category and complexity; a free-text \`route\` is kept as a note comment on the issue |
| \`duplicate\` | an issue or a requirement | on an issue, drops it naming the root, with a relates edge to it; on a requirement, drops it naming the requirement it repeats (\`REQUIREMENT_DUPLICATE_TARGET_INVALID\` for itself, an unknown or a dropped one; \`REQUIREMENT_HAS_LIVE_ISSUES\` while live issues link to it) |
| \`feedback_triage\` | a feedback item | the route on the item (${guideRef('feedback-triage')}) |
| \`design_change\` | a workflow design | nothing in the design: the accepted suggestion records that the design owes a revision touching the steps and edges it names |

A payload that does not parse for its kind is \`SUGGESTION_PAYLOAD_INVALID\`, naming the path; a target
the kind does not take is \`SUGGESTION_TARGET_INVALID\`.

### The base revision is checked twice
- On a requirement, \`baseRevision\` is the head you read; on a workflow, the design \`revision\` you
  read; on an issue or a feedback item, and on a requirement with no current revision yet, it is
  \`null\`. A \`null\` on a target that holds a revision is \`SUGGESTION_BASE_REQUIRED\`, naming it. A \`revision_diff\` on a requirement with an
  open (draft or proposed) revision is based on that open revision instead, and its accept rewrites
  that revision in place, landing it proposed: a new requirement's draft can be improved before it is
  ever agreed (REQ-30 BC-3).
- It is compared with the head (or that open revision) **when the suggestion is written and again
  when it is accepted**. A moved base is \`SUGGESTION_BASE_STALE\`, naming both revisions. At accept the
  row is also marked \`stale\`. A number sent against a target that holds no revision is the same
  refusal, and it says to send \`baseRevision: null\`: no number is valid there, \`0\` included.
- The BA assistant's \`ba_suggest\` takes no base from the model: it uses what that turn's
  \`ba_read_requirement\` returned, or reads it at creation.
- Every proposed suggestion on a requirement goes \`stale\` the moment a newer revision of it is
  accepted, and accepting one \`revision_diff\` stales the other proposed suggestions on that
  requirement. Read the head again and propose against it; never re-send a stale payload unchanged.

### Before you write one
- An open suggestion of the same kind proposing the same change on the same target is
  \`SUGGESTION_DUPLICATE\`, naming it: the comparison ignores key order.
- Say why on the suggestion, never in its payload: \`rationale\` (optional, at most ${REASON_TEXT_MAX} characters) is
  kept on the row, and \`supersedes\` names the earlier suggestion of this project it answers or
  replaces by id (\`SUGGESTION_SUPERSEDES_UNKNOWN\` for an id the project does not hold, another
  project's included). Neither is copied into what the accept writes, so a re-proposal answers the
  rejection it follows there rather than in a breakdown slice's description, which becomes the filed
  issue's. Naming a rejected suggestion does not lift \`SUGGESTION_REJECTED_BEFORE\`: change the payload.
- At most ${SUGGESTION_MAX_OPEN_PER_TARGET} proposed suggestions wait on one target; another is
  \`SUGGESTION_QUEUE_FULL\` until one is decided.
- A \`breakdown\` is the project master's to propose (workflow requirement-to-delivery step
  \`breakdown\`): proposing or revising one takes \`suggestions.write\` (project member), and
  without it the call is \`PERMISSION_FORBIDDEN\`. A requirement revision holds one open breakdown; a
  second is \`SUGGESTION_BREAKDOWN_OPEN\`. Every issue carries at least one criterion and every
  criterion names the BC it traces to (\`tracesTo\`). The master owes it from the agree on,
  at the latest ${BREAKDOWN_SLA_WORKING_DAYS} working days after it; the requirement's standing serves
  the task with that latest day.
- Accepting a \`breakdown\` is judged by the breakdown checklist: each issue's criteria trace a
  current BC, every current BC is traced or listed in \`uncovered\` with a reason, and each issue
  states its complexity; a gap is refused \`CHECKLIST_INCOMPLETE\` on \`/answers/<question>\`,
  naming it. Where the project document's \`approvals.breakdown\` is on, the accept takes
  \`suggestions.approve\`; off (the default), \`suggestions.write\`. Its issues are filed at draft and
  each is then admitted to \`open\` under the issue-ready checklist and the \`approvals.admit\` setting;
  one with a gap stays at draft, and the accept's effect names each issue's \`admission\` and its gaps.
- A \`breakdown\` is checked at write and at accept: a \`tracesTo\` naming a BC the base revision lacks, a
  \`blockedBy\` index outside the breakdown or a cycle among them is \`SUGGESTION_PAYLOAD_INVALID\`; a
  string \`blockedBy\` names an existing issue of this project by key or uuid, and one that resolves to
  nothing here is \`SUGGESTION_BLOCKER_UNKNOWN\`, a closed, dropped or archived one
  \`SUGGESTION_BLOCKER_TERMINAL\`.
- Each breakdown issue carries \`complexity\` (\`xs\` to \`xl\`): an empty one would pick the heaviest run
  rung, so a missing one is \`SUGGESTION_PAYLOAD_INVALID\` at its path. \`priority\` defaults to
  \`${BREAKDOWN_ISSUE_DEFAULTS.priority}\` and \`category\` to \`${BREAKDOWN_ISSUE_DEFAULTS.category}\`; the accept's effect names, per
  issue, what was written and which fields took the default.
- \`builds\` names the design the issue builds, one the requirement's latest baseline pins (\`null\`:
  none). Left out, the one pinned design is taken and none links nothing; with several pinned it is
  \`SUGGESTION_BUILD_UNNAMED\`, and a flow the baseline does not pin \`SUGGESTION_BUILD_UNPINNED\`.
  \`steps\` names the steps of that design the issue builds, stored on its build link; a step the
  design's latest revision does not hold is \`WORKFLOW_NODE_UNKNOWN\`, and steps on an issue that
  builds no design \`SUGGESTION_BUILD_STEPS_UNBUILT\`.
- \`contractWaits\` \`[{ contract, minVersion, dueAt? }]\` names, per issue, the provider versions it
  builds against that are not approved yet; each is written as the issue's wait (\`contract >= minVersion\`)
  in the accept's transaction, so what is accepted is what holds the issue. A wait is checked at write and
  at accept as \`POST /api/issues/:id/contract-waits\` checks it: a contract the project's interface
  neither publishes nor consumes is \`CONTRACT_WAIT_CONTRACT_UNKNOWN\`, a version outside the provider's
  scheme \`CONTRACT_WAIT_VERSION_NOT_IN_SCHEME\`, a malformed or past \`dueAt\`
  \`CONTRACT_WAIT_DUE_MALFORMED\` / \`CONTRACT_WAIT_DUE_PAST\`, and a second wait of one issue on the same
  contract \`CONTRACT_WAIT_DUPLICATE\`, each at its path. A version already approved settles its wait as
  it is written; the accept's effect names each wait per issue.

### Deciding
- **accept** \`{ reason? }\` and **reject** \`{ reason }\` take
  \`suggestions.approve\` on the project (project admin, or an org owner or admin), person or agent alike,
  its producer included; without it the call is refused \`PERMISSION_FORBIDDEN\`. An accept's reason is kept on the suggestion and is where the authority
  behind it is named. A rejection must say why (\`SUGGESTION_REJECT_REASON_REQUIRED\`), and that reason
  is what keeps the next suggestion on the target from repeating it.
- **revise** \`{ payload, reason }\` is a reviewer's edit. The original is rejected with
  the reason, and a new suggestion carrying the whole new payload is proposed by the reviewer in the
  same write, naming the original in \`revises\`; every check a new suggestion takes applies to it.
  Revising rejects the original, so it takes \`suggestions.approve\` like any decision
  (\`PERMISSION_FORBIDDEN\`), and a payload that changes nothing is
  \`SUGGESTION_REVISION_UNCHANGED\`. Its producer's own revise is the author changing what they asked:
  the new suggestion is proposed the same way and the original is **withdrawn**, not rejected, so it
  takes the \`project.write\` a withdraw takes and its \`reason\` may be empty.
- **withdraw** is the producer retracting its own (\`SUGGESTION_WITHDRAW_FORBIDDEN\` for anybody else,
  who rejects or revises it instead).
- A decided suggestion stays decided: accepting, rejecting or withdrawing it again is
  \`SUGGESTION_DECIDED\`.
- A suggestion nobody decides within ${SUGGESTION_STALE_AFTER_DAYS} days goes \`stale\`; a rejected,
  stale or withdrawn one loses its payload and its rationale ${SUGGESTION_PURGE_PAYLOAD_AFTER_DAYS} days
  after the decision.

### Reading them
\`GET …/suggestions\` takes \`?requirement=\`, \`issue\`, \`feedback\` or \`workflow\`, and \`status\` (comma-separated);
it answers each suggestion whole, and \`view=summary\` leaves the payloads and rationales out. A \`proposed\` breakdown
also carries \`breakdown\`: each slice as its accept would file it at the requirement's head — criteria
by BC code, the pinned design and the revision the baseline pins it at, each \`blockedBy\` resolved — with
the accept's refusal where it would refuse, and \`unreadable\` naming why a stored payload no longer parses. Statuses: \`proposed\` (waits on a decision),
\`accepted\`, \`rejected\`, \`stale\`, \`withdrawn\`. Requirement revisions themselves are in
${guideRef('requirement-lifecycle')}.`,
};
