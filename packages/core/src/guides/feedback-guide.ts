import { guideRef } from './guide-ref.js';
import { OWNER_ASK_LIST } from './owner-ask.js';
import type { CoreGuide } from './types.js';

export const FEEDBACK_TRIAGE_GUIDE: CoreGuide = {
  slug: 'feedback-triage',
  audience: 'agent',
  title: 'Feedback: filing, triage, resolution and verification',
  index: {
    gives: 'FB-n phases, routing, decline, reopen',
    when: 'you file or triage product feedback',
  },
  summary:
    'How a product feedback item (FB-n) is filed about one target, why its planned and resolved phases are read from the work it was routed to, who routes it (the approvals.triage setting), how an agent without that permission proposes a route a holder accepts, the clarification questions asked of the reporter, duplicates, decline, verify and reopen, and what a sensitive project withholds.',
  version: 3,
  body: `## Feedback: filing, triage, resolution and verification

A feedback item (FB-n) is what a reporter says is wrong or wanted in the product. The door is
\`/api/projects/:id/feedback\`: \`POST\` files one (\`create\` below) and \`GET\` lists them,
\`GET …/feedback/:fb\` reads one, \`GET …/feedback/endpoints\` lists the routes, tools and commands the
project serves, \`GET …/feedback/:fb/checklist\` reads the triage checklist (the form, the \`answers\` input and
where the item stands), and each act below is \`POST …/feedback/:fb/<act>\` (\`triage\`, \`snooze\`, \`messages\`, \`retarget\`, \`verify\`, \`verify-ask\`, \`reopen\`, \`confirm-wait\`, \`clarification\`). It is not an agent report,
an agent's report about its own run: \`POST …/feedback/promote\` turns one of this project's reports
into FB-n when it is product feedback after all.

### Filing
- \`create\` takes a \`kind\` (\`bug\`, \`change_request\`, \`question\`, \`idea\`; core files \`contract_change\` itself), a
  \`title\`, and **exactly one** target: a \`requirement\`, \`issue\`, \`release\` or \`workflow\` of this
  project by reference, an \`endpoint\` it serves, or a \`screen\` named in words. Two targets is
  \`FEEDBACK_TARGET_NOT_ONE\`; a \`screen\` is where the item was seen, so \`whereSeen\` beside it is
  \`FEEDBACK_SCREEN_TWICE\`; a reference that resolves to nothing is \`FEEDBACK_TARGET_UNKNOWN\`, one in
  another project \`FEEDBACK_TARGET_NOT_IN_PROJECT\`.
- An \`endpoint\` is an API route, tool or command, never free text: an element of the current (approved)
  version of an openapi contract (\`GET /pets\`), an mcp-tools contract (a tool's name, not one of its
  input properties) or a cli contract (a command as typed, \`forge record verdict\`, not one of its flags)
  that this project provides. Send it bare, or as \`<contract>:<element>\` where two
  contracts serve the same name (\`FEEDBACK_TARGET_NOT_ONE\` until you do). A name the project does not
  serve is \`FEEDBACK_TARGET_UNKNOWN\`, naming what it does serve; a project that provides no such
  contract serves nothing, and the refusal says so. The item reads back keyed \`<contract>:<element>\`.

### Filing from a product's server
A product's own server files with a **server key** instead of a person's token. A holder of
\`project.admin\`, person or agent, mints one with \`POST …/feedback/server-keys\` \`{ product, expiresAt? }\`
(the \`fsk_…\` secret is shown once), lists them with \`GET\`, and revokes one with \`DELETE …/server-keys/:keyId\`.
The key admits \`POST /api/projects/:id/feedback\` on its project alone, the reporter recorded as the product;
\`GET …/feedback/FB-n\` reads \`{ key, phase, chip }\` of an item its product filed, another's is \`FEEDBACK_SERVER_KEY_NOT_ITS_FILING\` (403).
Anywhere else it is \`FEEDBACK_SERVER_KEY_SCOPE\` (403). Unknown, revoked or expired is
\`FEEDBACK_SERVER_KEY_UNKNOWN\`, \`_REVOKED\` or \`_EXPIRED\` (401); over 30 filings an hour,
\`FEEDBACK_SERVER_KEY_RATE_LIMITED\` (429). Nothing is filed on a refusal.

### Reporting from a page
\`POST …/feedback/report\` \`{ said, whereSeen, kind?, screenshot?: { name, mime, contentBase64, redacted } }\` is
the top bar's Feedback: one sentence and the page's screenshot, filed as the caller, who needs only to read the
project. The target is read off \`whereSeen\` (a requirement's or an issue's page names it, any other page is a
\`screen\`), and the agent reads \`kind\` and \`severity\` from the sentence and decides whether it repeats one of
the open items most like it. A repeat joins that item as an occurrence, its words and screenshot kept on it, and
answers \`200\` with \`created: false\`; anything else is a new item, \`201\`. Where the agent cannot read the
sentence (a \`no_egress\` project, no model configured) a member's report is \`FEEDBACK_KIND_NEEDED\` until it names
\`kind\`. A screenshot the store refuses files the item without it and says why (\`screenshot.state: not_kept\`).
An intake key's report (\`scope: report\`) is stored first: it answers \`201\` with its FB key at once, files under
\`kind\` or, where none is named, a provisional \`idea\` at \`medium\`, and joins only a word-for-word repeat of an open
item. The embedding and the agent's reading of kind and severity run after the answer and write onto the item; where
no model is set the item stays so, the step logs \`FEEDBACK_READING_UNAVAILABLE\` or \`FEEDBACK_NOT_EMBEDDED\`, and
the submit never fails for it (never \`FEEDBACK_KIND_NEEDED\`). A repeat the agent would have named is left to triage.
A repeat caught at filing (here, or by the Forge door's signal) is an occurrence; a duplicate a triage finds later
was already an item and keeps its row, following its root through \`duplicateOf\`. Both read as the item's reporters.

### Correcting what an item is about
- \`retarget\` \`{ requirement | issue | release | workflow | endpoint | screen, node?, reason? }\` moves the item to
  another target, so an item filed about a screen moves to the requirement that later records its
  rule, and that requirement then lists it. It takes \`feedback.approve\` (\`PERMISSION_FORBIDDEN\`
  without it) and is open at every phase, verified and declined included; status, route and phase
  are left as they were.
- The target is named and refused exactly as at create (\`FEEDBACK_TARGET_NOT_ONE\`,
  \`FEEDBACK_TARGET_UNKNOWN\`, \`FEEDBACK_TARGET_NOT_IN_PROJECT\`, and a \`node\` only beside a workflow).
  A REQ-n or ISS-n key is read inside the item's own project.
- Also refused: the target the item already has (\`FEEDBACK_TARGET_UNCHANGED\`), an item core filed about
  a contract version (\`FEEDBACK_TARGET_CORE_FILED\`), an item routed as a revision moved off the
  requirement its suggestion revises (\`FEEDBACK_ROUTE_TARGET_MISMATCH\`), and a screen for an item whose
  reporter data was deleted (\`FEEDBACK_ALREADY_REDACTED\`).
- Leaving a screen keeps the screen text as where the item was seen. Each move is a \`retargeted\`
  decision naming the new target and the one it replaced, with the approver's \`reason\`.

### Stored status against the phase you read
Each stored status is written by an act, never derived: \`new\`, \`triaged\`, \`reopened\`, \`verified\`, \`declined\`. Whoever holds the act takes it, the project's master included where it holds the permission (below).
Two more phases are **read, never written**, from the work the item was routed to:
- \`planned\`: the route's carrier is alive and has not shipped (the linked issue is open, the
  revision proposal is proposed or accepted but not delivered, the new requirement is not delivered,
  the root of a duplicate is unresolved). An agreed requirement keeps the item planned: agreeing only
  plans the work.
- \`resolved\`: the linked issue is closed, the accepted revision is delivered, the routed requirement
  is delivered, or the answer was posted. A duplicate is resolved with its root, and declined with it.
- A route whose carrier died (the issue dropped, the suggestion rejected, the requirement dropped) reads
  \`triaged\` again, and waits to be routed anew by whoever \`approvals.triage\` asks.
- An issue route carried by several issues reads them all: a dropped one carries nothing, the item is
  \`resolved\` once every other is closed, \`planned\` while any is open (waiting on each still open), and
  \`triaged\` only when every one was dropped.

Nothing reads an item as \`verified\` and nothing verifies it by itself: someone on the project verifies it by the act, or the
reporter's confirm in the fix's preview does as theirs (below).

### Triage: whoever the project's approvals.triage asks answers the triage checklist and writes the route in the same act
- An item reaches \`triaged\` only through the triage checklist (Feedback lifecycle r14 \`triage-check\`),
  the same at every door: the API, the web, a suggestion's accept and the assistant's diagnosis. Its
  questions are the kind and the requirement (the item's own: correct the kind with \`kind\`, the
  requirement by retargeting or by naming a criterion), and, in \`answers\`, \`criterion\` (the
  \`REQ-n BC-m\` it violates, or \`none\`), \`severity\` and \`reproduced\` (how, and what shows it, or what
  was tried and why it could not be), with the route as the triage's own \`route\`. A \`reproduced\` that names
  no attempt, a bare yes or no, is \`FEEDBACK_REPRODUCTION_EMPTY\`. Each missing answer is refused
  \`CHECKLIST_INCOMPLETE\` on \`/answers/<question>\`, naming the question; a wrong one
  \`CHECKLIST_ANSWER_INVALID\`; a criterion that does not stand now, or is of another requirement than
  the item's, \`FEEDBACK_CRITERION_INVALID\`. The refused move is recorded, and a passed one keeps every
  answer with its source.
- **Short form:** a bug naming the criterion it violates needs only \`criterion\`, \`severity\` and
  \`reproduced\`: the route is \`issue\` (or \`duplicate\`; any other is \`FEEDBACK_ROUTE_TARGET_MISMATCH\`),
  and the draft it files delivers the criterion's requirement.
- A person picks one of \`issue\`, \`revision\`, \`new_requirement\`, \`answer\`, \`duplicate\` or \`decline\`
  (Feedback triage r16 \`decide\`). A contract change takes the issue route
  (\`FEEDBACK_ROUTE_TARGET_MISMATCH\` otherwise), and one naming no provider contract version is
  \`FEEDBACK_CONTRACT_UNNAMED\` until the triage's \`kind\` moves it off \`contract_change\`. A revision for an item about
  no agreed requirement, a suggestion that is not a revision_diff of that requirement, or a
  new-requirement route carried by a requirement that is not a draft is also \`FEEDBACK_ROUTE_TARGET_MISMATCH\`.
- The route is written in the triage act, with what carries it: \`issue\` (\`issue\` to link one existing
  issue, or a list of up to 50 when several deliver it, one issue named twice being
  \`FEEDBACK_CARRIER_REPEATED\` at \`/issue/<n>\`; or
  \`createIssue\` to file a draft, which takes the requirement of the item's target, or of its target
  issue; naming neither files a draft; \`createIssue\` also takes the draft's \`complexity\`, \`category\` and
  \`priority\`, which otherwise follow the item's kind and severity, and refuses any other key by name), \`revision\` (\`suggestion\`), \`new_requirement\` (\`requirement\`,
  a draft, or \`title\` to start one) and \`answer\` (the text the reporter reads, \`FEEDBACK_ANSWER_MISSING\`
  without it). A carrier of another route is \`FEEDBACK_ROUTE_TARGET_MISMATCH\`; two alternatives at once,
  or a route that needs a carrier and names none, \`FEEDBACK_ROUTE_INCOMPLETE\`.
- **File the draft with its criteria**: \`createIssue.criteria: [{ statement }]\` writes them as its typed
  criteria in the same act, numbered in order. A draft filed with none is answered with an
  \`ISSUE_FILED_WITHOUT_CRITERIA\` warning naming \`PUT /api/issues/:id/criteria\`; put them there before it is built.
- **A person names no issue.** On a person's web session a triage carrying \`issue\`, \`createIssue.title\` or
  \`createIssue.description\` is refused \`FEEDBACK_ISSUE_ACT_FORBIDDEN\` at that field, nothing written: the
  person routes the item to a fix (\`{ route: "issue", createIssue: {} }\`) and the project's agents file or
  link the issue on their own tokens (REQ-68 BC-6).
- **An answer to a reopened item names what it answers**: \`inReplyTo\`, the id of the reopen or reply the
  item stands on (its latest; each decision in \`decisions\` carries its \`id\`). Without it the answer is
  \`FEEDBACK_ANSWER_UNADDRESSED\`, which quotes what that reopen or reply said and names its id; naming any
  other, or naming one on an item no reopen or reply stands on, is \`FEEDBACK_ANSWER_STALE\`: read the item
  again and answer what it says now. \`inReplyTo\` on another route is \`FEEDBACK_ROUTE_TARGET_MISMATCH\`.
  The answer's decision keeps it as \`inReplyTo\`.
- **duplicate** names its root in the triage (\`duplicateOf\`): a root that is not itself a duplicate, and
  an item others point at stays a root (\`FEEDBACK_DUPLICATE_CHAIN\` names the root to use instead); an
  item is never its own duplicate (\`FEEDBACK_DUPLICATE_SELF\`). Route to the similar hit's root: a hit
  that is itself a duplicate names it in \`duplicateOf\`, and every hit names its root's carrier issues in
  \`carriers\` (empty where none carries it), so name that root, and its carrier where you link one.
- **decline** is an act, not a route: its reason, in \`note\`, the reporter reads
  (\`FEEDBACK_DECLINE_REASON_REQUIRED\`), it carries no \`answers\` (\`CHECKLIST_ANSWER_INVALID\`), and it
  moves the item to \`declined\`. 180 days after the
  decline the nightly retention pass removes its attachments and embedding; the row stays.
- **Who routes is the project's setting.** \`approvals.triage\` in the project document (gate
  \`approval_triage\`) is on wherever nothing sets it, under every gate profile: routing then takes \`feedback.approve\`
  on the project (project admin, or an org owner or admin), person or agent alike, and outside a strict gate profile the
  project's master holds it too: an agent's token, or a paired box's, that writes the project. Set it \`false\` and any
  holder of \`project.write\` routes the item, agents included; strict enforces it whatever it says. A decline takes
  \`feedback.approve\` either way. Without the permission the call is refused \`PERMISSION_FORBIDDEN\`, naming the
  permission, the gate and what relaxes it. Without it, send \`POST /api/projects/:id/suggestions\`
  \`{ kind: 'feedback_triage', feedback, payload }\`, the payload a triage with its \`answers\`, which writes a \`feedback_triage\` suggestion stamped by core with the nearest
  item (\`dedup\`, or why dedup did not run); a holder accepts it (\`POST /api/projects/:id/suggestions/:sid/accept\`), and the
  accept is the triage (${guideRef('suggestions')}). Outside strict, triaging a new item is routine intake and
  the master's: it routes the item, or accepts or rejects a proposed triage, with no person's click; it asks a person
  only a choice that is serious (${OWNER_ASK_LIST}).
- Triage is picked while the item is \`new\`, \`reopened\`, or \`triaged\` with nothing carrying it; any
  other phase is \`FEEDBACK_STATUS_INVALID\`.

### The value check on filing
Every filed item gets the same value check a requirement does (requirements guide, The value check).
The assistant's proposed triage follows it: a refusal proposes \`decline\` with its reason as the
note, a merge proposes \`duplicate\` with \`duplicateOf\`, and while a blocking question waits on the
reporter no triage is proposed at all. The reporter answers it at
\`POST /api/projects/:id/intake-drafts/:ref/answers\` (\`:ref\` the FB-n). A holder of \`feedback.approve\` still decides.

### The verbs of a new item
Each is a state transition, refused by name where it does not apply: a decline and a snooze by a holder of
\`feedback.approve\`, a merge by whoever \`approvals.triage\` asks, as any route.
No verb moves an item to \`triaged\` around the checklist.
- \`triage\` with route \`decline\` and a \`note\` declines it; every reporter merged into the item with a bell gets one
  notice naming the reason (\`FEEDBACK_DECLINE_REASON_REQUIRED\` without one).
- \`triage\` with route \`duplicate\`, \`duplicateOf\` and its \`answers\` merges it into an original: its reporter and evidence read on the
  original, its own record stays, and its reporter gets one notice naming the original. Itself is
  \`FEEDBACK_DUPLICATE_SELF\`, a declined original \`FEEDBACK_DUPLICATE_OF_DECLINED\`, a chain \`FEEDBACK_DUPLICATE_CHAIN\`.
- \`snooze\` \`{ until, reason }\` parks a new or reopened item out of New until a date still to come
  (\`FEEDBACK_SNOOZE_PAST\`, beyond a year \`FEEDBACK_SNOOZE_TOO_FAR\`, no reason \`FEEDBACK_SNOOZE_REASON_REQUIRED\`);
  it reads \`snoozed\` until then and is New again after, with nothing to clear. Triaging it lifts the snooze.

### Messages to reporters
\`POST …/feedback/:fb/messages/preview\` \`{ audience, text }\` answers the exact notice and who would get it, writing
nothing; \`POST …/messages\` with the same body sends it. \`audience\` is \`reporter\` (the item's own),
\`all_reporters\` (everyone whose repeat joined it, and the reporters of every duplicate merged into it, too) or \`internal\`, a note for project members
that is stored and read back but never sent as a notice and has no preview. A message needs \`feedback.approve\`,
a note \`project.write\`; a message reaching no reporter with a bell is \`FEEDBACK_MESSAGE_NO_RECIPIENT\`.

### Asking the reporter
\`clarification\` \`{ prompt, needed, recommended }\` asks the reporter a question with the answer you
recommend, which they send by one click or write over, before the item is routed
(\`FEEDBACK_CLARIFICATION_CLOSED\` once it is past \`new\` or \`reopened\`). Ask the questions you need,
each its own call. The answer never edits the item. Picking a
route, declining included, closes the open question.

### After it ships
- \`verify\` follows \`resolved\` and nothing else (\`FEEDBACK_NOT_RESOLVED\`): an item is never verified
  before its fix shipped. A carrier shipped with a criterion whose latest verdict is \`fail\` resolves
  nothing: the item reads planned naming it, such as \`ISS-18 c2\`, and nothing verifies it
  (\`FEEDBACK_CARRIER_FAILED\`) until a release ships it passing. The reporter or anyone on the
  project (\`project.read\`) verifies, and the decision records who and when
  (\`PERMISSION_FORBIDDEN\` to someone with no role on the project).
- Nobody verifying is read from the record for a person (Feedback lifecycle r14 \`loop-check\`): every
  15 minutes core dates the first sight of \`resolved\`, and once the project's
  \`feedback.verifyWindowDays\` (default 7, 1 to 90) have run with no reply it writes on the item what
  the record reads: "the record reads it gone: REQ-n BC-m passes on the running build, …" where the
  criterion its triage named violated passes and nothing was filed against it since, else why the
  record cannot say. The item stays resolved and waits on a holder of \`feedback.approve\`, who
  verifies or reopens it through \`verify\` or \`reopen\`: Forge verifies nothing by itself, a record
  that reads it gone included (the owner's ruling of 2026-10-14). A reopen or a re-route clears the
  date.
- When the release that ships an item's last carrier is stamped, its reporter is asked to confirm by
  itself: the notice names the release, what its note says changed, the violated criterion's verdict on
  the running build and its clip, and stands on their bell until they verify or reopen. The item's
  \`shipEvidence\` is that verdict and clip. A reporter that is an agent has no bell: its own read of the
  item asks it (\`shipNotice.how\` \`asked\`, the item waiting on that agent), it owes nobody a relay, and it
  answers through \`POST /api/forge/feedback/:key/verify|reopen\` \`{ evidence }\` or the MCP actions
  \`feedback.verify\`/\`feedback.reopen\`, with what it ran and saw (\`FEEDBACK_EVIDENCE_REQUIRED\` without it on any door,
  \`FORGE_FEEDBACK_NOT_YOURS\` on an item another account filed). The master of the project the agent
  reported from is owed that confirm: its pass names each such item with the door to settle it through,
  the release that ships one wakes it, and that door admits it, an agent writing that project, to read,
  verify and reopen the item for its reporter.
- \`confirm-wait\` \`{ until, on?, reason, rid?, thread? }\` (\`POST …/feedback/:fb/confirm-wait\` or
  \`POST /api/forge/feedback/:key/confirm-wait\`) records why such a confirm waits, where only a later
  event can test the fix: the agent reporter or its master sets it on a shipped item an agent reported
  (\`FEEDBACK_CONFIRM_WAIT_NOT_OWED\` otherwise). The pass leaves the item out until \`until\` (within
  30 days, \`FEEDBACK_CONFIRM_WAIT_PAST\`/\`_TOO_FAR\`) or, with \`on: room_message\`, a member's next
  message in the one thread it waits on: the thread the item was recorded from, or the group and
  thread named as \`rid\` and \`thread\` (\`FEEDBACK_CONFIRM_WAIT_NO_THREAD\` where neither is known,
  \`FEEDBACK_CONFIRM_WAIT_ROOM\` for a group no room of that project answers); a message elsewhere
  leaves it. Or at once when an issue carrying the fix is reopened. Then the pass names it again saying
  which, naming the message that ended it; the item reads \`confirmWait\` meanwhile and
  \`confirmWaitMet\` (the message's id, group, thread, author, time and words) after. No reason is \`FEEDBACK_CONFIRM_WAIT_REASON_REQUIRED\`; the verify or reopen
  clears it.
- \`verify-ask\` sends a resolved item to its reporter's bell again, where it stays until the item is
  verified or reopened. It takes \`feedback.approve\`, follows \`resolved\` (\`FEEDBACK_NOT_RESOLVED\`),
  and is refused to the reporter themselves (\`FEEDBACK_VERIFY_ASK_SELF\`): they verify instead.
- \`reopen\` \`{ reason }\` also follows \`resolved\`, says what the fix does not answer
  (\`FEEDBACK_REOPEN_REASON_REQUIRED\`), and sends the item back to triage.
- The reporter of an item about Forge replies to its answer through \`POST /api/forge/feedback/:key/reply\`
  \`{ evidence }\` or the MCP action \`feedback.reply\`: once per answer, with what the answer leaves open
  (\`FEEDBACK_EVIDENCE_REQUIRED\` without it). It sends the item back to triage as a reopen does, kept as a
  \`replied\` decision. Replying again before the next answer is \`FEEDBACK_REPLY_SPENT\`; an item that
  stands on no answer is \`FEEDBACK_REPLY_NO_ANSWER\`.
- An answer reaches its reporter's own session once, without anyone polling: the forge-runner hook asks
  \`POST /api/forge/feedback/answers/claim\` on the session's prompt (and on a tool call 30 s after its last
  ask), as the account its checkout files with, and tells the session \`FB-n answered: <text>\` with one
  line not to post it in the project channel. The claim records each answer as told; a later answer on
  the same item is told again. Answers given before migration 0549 are recorded \`predates\` and never told.
- Every triage, decline, verify, reopen, reply, redaction, promotion and retarget is kept as its own decision
  record, so a re-triage keeps the history.

### Sensitive projects
On a project whose data policy is \`redact\` or \`no_egress\`, the title, body, where-seen text, answer and
every decision reason are scrubbed on write. On a \`no_egress\` project every answer of this door carries
metadata only, and a text search (\`q\`) is \`FEEDBACK_SEARCH_WITHHELD\`: list by phase instead.
A screenshot's bytes cannot be scrubbed, so on a \`redact\` project a model is handed one only where its uploader
said nothing personal shows (\`redacted: true\`); any other is \`EGRESS_BYTES_UNREDACTED\`, and on \`no_egress\` none.
\`DELETE …/feedback/:fb/reporter-data\` deletes an item's text, attachments and embedding while keeping the row; it takes
\`feedback.redact\` (project admin), which a full token holds where its holder does and a named token only
where its grant names it (\`PERMISSION_FORBIDDEN\` without it). It deletes the item's mockups too, so while
another item is filed about one of them it is \`FEEDBACK_REDACT_MOCKUP_TARGETED\`, naming that item: retarget it first.

### Reading the list
\`GET …/feedback\` \`?phase=&q=&requirement=\` answers each item's derived phase and who it waits on, read for the viewer:
the project's master to triage a new or reopened item, or to accept or reject a triage proposed on one, unless the
project is strict, where whoever \`approvals.triage\` asks triages it (the one rule of who owes an act; a live master is not
asked); whoever \`approvals.triage\` asks to reroute a triaged one whose carrier died; the carrier to ship a planned one, or, where that carrier waits at \`awaiting_release\`, whoever
makes the release (a release approver, a writer cutting it, or with no release model a writer releasing it by hand), and anyone
to verify a resolved one, which is owed by nobody and so reads \`You\` for no one. It reads \`You\` only where the viewer holds that act.
\`GET …/feedback/:fb/similar\` compares stored embeddings to find likely duplicates: each hit answers its key, title,
phase and similarity, its root where it is itself a duplicate (\`duplicateOf\`, else null), and the issues carrying
that root's route (\`carriers\`, empty where none does). How a requirement a
feedback item revises moves is in ${guideRef('requirement-lifecycle')}.`,
};
