# Lessons: Forge learns from every correction and stops to ask when a lesson confuses

**Removed when:** REQ-50's eight criteria hold a counting verdict. After that, what holds is the code:
`packages/contracts/src/lessons.ts`, `packages/core/src/lessons/`, and migrations 0510, 0522, 0578 and 0588.

Requirement REQ-50 r2, BC-1..9. The owner said, 2026-10-21: "learn, but when using it you find a
confusion, report it so it is handled at once ... without learning, the same errors repeat, which is
very annoying for users, and the agents stay dumb". And ruled, 2026-10-23 (REQ-50 r2 BC-9, REQ-33
BC-9): lessons are internal to Forge. Agents and core read them, no screen shows a lesson, a
confusion or the monthly record to a person, and no person is asked to approve, reject, edit, retire,
keep or decide one.

It builds on the steward runtime (`docs/proposals/steward-agent.md`). Owner rules it keeps: agents act
and core never decides; gate as little as possible; a page is properties plus short rows; a refusal
names what was wrong; models go only through the gateway.

## 1. Correction sources (BC-1)

A correction is one row in `corrections`: the item it corrects, the reason as said, who said it and
with what agency, and the source. One row per source event, by a unique `(source, source_ref)`, so a
retried delivery never doubles it. A return or rejection with no reason is not a correction.

| Source | Recorded where | Item |
|---|---|---|
| `mockup_returned`, `mockup_accepted` (a reason given) | The `lessons-corrections` consumer of `mockup.transitioned`. `TRANSITION_EVENTS` gains `mockup: [accepted, returned]`, and the event carries the kernel move's reason and actor. The mockup's key is read as a `MockupView` through a lessons port, so nothing reaches into the mockups module's tables, which ISS-600 is rewriting. | The mockup (`MK-n`) |
| `suggestion_rejected` | `suggestions/service.ts:rejectSuggestion`, in its own transaction | The suggestion, keyed by its target |
| `design_returned` | `workflows/design-record.ts:recordDecision` on a `return` | The workflow |
| `revision_returned` | `requirements/service.ts:returnRevision` | The requirement (`REQ-n`) and its area |
| `verdict_failed` | `issues/criteria/verdict-record.ts:recordVerdict` on a `fail` with a reason | The issue (`ISS-n`) and the criterion |
| `chat` | The `lessons-chat` consumer of `chat.replied` (below) | The conversation and the assistant message corrected |
| `room` | The `lessons-room` consumer of `room.replied` (below; ISS-867) | The room thread's conversation, keyed `Room <rid>` |
| `feedback_triaged` | `feedback/triage.ts:triageIn` on a first triage onto work of a bug or change request, never a duplicate (ISS-867), via `feedback/correction.ts`; the reporter's own words, said by the reporter | The feedback item (`FB-n`) and its requirement's area |
| `feedback_declined` | `feedback/service.ts:declineIn` on a decline with a reason (ISS-867); said by the triager | The feedback item (`FB-n`) |

**Chat.** A person's message is a correction candidate only when it follows an assistant turn in a
project chat. `assistant/turn-lessons.ts:noteTurnLessons` emits `chat.replied` (ids only) when that turn is stored.
The consumer asks the fast model, through the gateway, whether the reply corrects the assistant: a
yes/no, a confidence, and one sentence saying what was wrong. It keeps the correction only at
confidence 0.7 or above (`CHAT_CORRECTION_THRESHOLD`). No screen shows a kept correction. A gateway
miss leaves the message as it is and logs the miss. The message never becomes a correction because
the model was unreachable.

**Room.** A member's message in a bound room's thread is a candidate on the same terms: it follows
the bot's answer there (a `system` note between is skipped; a line core wrote in the bot's place is
no answer), it was handed to the room's session, and it is not addressed to others.
`support/room-replies.ts:noteRoomMessage` emits `room.replied` in the transaction that stores the
message, through `assistant/turn-lessons.ts:repliesOf`, the rule `noteTurnLessons` uses; a
redelivered frame is no new message, so nothing is emitted twice. `lessons/consumers.ts:correctionFromReply`
reads both events with the one classifier and threshold, on the scrubbed text stored. The writer is
the Forge user their chat account resolves to (`support/ops-asker.ts:forgeUserOfWriter`: a confirmed
speaker link, or the chat server's verified address), else `by_user_id` is null: the correction is
kept, and who said it stays on the message `source_ref` names. The bot's room lines keep their
`Lessons applied:` through `noteAppliedLessons`, as a chat answer does.

## 2. Where a lesson lives (BC-2, BC-3, BC-7)

The lesson's lifecycle lives in `lessons`. Its text reaches agents through project knowledge.

- **`lessons`** holds: the number (`L-n`, per project), one sentence, a scope, and a status moved only
  by the kernel. Scope is one of `project`, `area` (a requirement area) or `item_kind` (`requirement`,
  `workflow`, `mockup`, `suggestion`, `issue`, `chat`). The machine `lesson` runs proposed → approved |
  rejected, approved ⇄ held, and approved | held → retired. It also holds `applied_count`,
  `last_applied_at`, `superseded_by`, the reason it was rejected or retired, and the check issue.
- **Provenance** is the corrections linked to it (`corrections.lesson_id`).
- **Knowledge.** On approval, the lesson writes a knowledge entry `lesson-<n>` of a new kind, `lesson`,
  with `injection: on_demand` and metadata `{lessonId, scope}`. On hold or retirement the entry turns to
  `injection: none`: still readable by its slug, found by no knowledge search
  (`knowledge/lesson-entries.ts:notAWithdrawnLesson`). A proposed or rejected lesson has no entry, so no
  agent can read an unapproved lesson. The knowledge doors refuse a write to a `lesson` entry,
  `KNOWLEDGE_LESSON_OWNED`, so the one way to change one is the steward's decision.
- **Retrieval, never injection** (owner rule prompt-is-a-map, ISS-867; migration 0577 moved every
  approved entry from `always` to `on_demand`). The generic "Project rules" block leaves `lesson`
  entries out, and so does the guide index. No prompt carries a lesson's sentence: a "Lessons" map
  (`lessons/block.ts:lessonsMapText`) names the slugs of the lessons in scope, the narrowest scope and
  the newest first, within `LESSONS_MAP_MAX_CHARS`; past it the rest are counted and the list door
  named. The agent reads the ones its work needs. The map is in four places, each with its own door:
  - the job preamble (`prompt/facts/resolve.ts`) and the checkout orientation
    (`prompt/checkout-orientation.ts`): `GET /api/projects/:id/knowledge/<slug>` and knowledge search;
  - the assistant's system prompt (`assistant/external-chat.ts`): `forge_knowledge`;
  - the steward's turn prompt (`steward/lessons-block.ts`): `steward_read_lesson` and
    `steward_list_lessons`.

  Each agent's map names the `project` lessons, the `item_kind` lessons for the kinds it produces, and
  the `area` lessons for its subject's area. An agent with no subject gets every `area` lesson,
  labelled with its area.
- **Retirement (BC-7).** The steward retires a lesson in two cases, each with its reason in the
  kernel's record of the move: a lesson superseded by another, retired when its replacement is
  approved (`Superseded by L-n.`), and a lesson neither applied nor approved in 30 days, retired by
  the lessons pass (`gather.ts:retirementsDue`). Retiring keeps both the row and its knowledge entry,
  out of every prompt.

**Who proposes (BC-2).** The steward's lessons pass (`steward/lessons-pass.ts`, every
`LESSONS_PASS_MS`, only where the steward is on) reads the project's corrections that are unlinked
and not rejected, alongside its proposed and approved lessons. It asks the fast model to do three
things:
- reject each correction that is not one (it names nothing an agent did wrong, it is a probe, a
  question or noise), with a one-sentence reason. The steward writes `rejected_at`, `rejected_by`
  (its account) and `rejected_reason` on the row (`gather.ts:rejectCorrections`). A rejected
  correction is never linked, grouped or proposed from again (`gatherInput`, `linkRepeats` and
  `decide.ts:proposeLesson` each leave it out, the last refusing it by name), and the month counts it
  apart (section 6). The row is kept: a correction that is not one is still a state;
- link each correction that repeats an existing lesson;
- group the rest. Two or more similar corrections become a proposed lesson, authored by the steward
  account, with a sentence, a scope, the links to its corrections and, where it replaces one, the
  lesson it supersedes.

**Who decides (BC-2).** The same pass settles each proposal (`steward/lessons-review.ts`). It asks
the fast model to check the lesson against the corrections it came from, the approved lessons, and
the agreed or accepted requirements and approved designs in its scope (`steward/lessons-scope.ts`).
The steward account, which holds `suggestions.approve`, then approves it, edits and approves it, or
rejects it, each with a reason the kernel keeps. Where the model gives no usable answer, or the
decision is refused, the proposal stays proposed, is named in the log, and goes behind the other
proposals on the next pass (its `updated_at` moves, `gather.ts:deferLesson`): nothing is approved by
default, and one that keeps failing never holds its place ahead of the rest. No person reviews it. This pass is not a gateway turn: a steward run
is about one item, and this pass is about the whole project.

## 3. Applied lessons per output (BC-4)

`lesson_applications` holds one row per lesson per output: the output's kind (`chat_message`,
`steward_run`, `job`, `issue`) and ref, the agent, and when. Each application can be marked wrongly
applied once.

- The Lessons block tells every agent to end an output a lesson shaped with the line
  `Lessons applied: L-<n>, …`, or `Lessons applied: none`: a placeholder, since agents copied a
  real pair of numbers from the example.
- Core reads that line out of the assistant's stored reply and the steward run's final text.
- A run or master records it with `POST /api/projects/:id/lessons/applied
  {lessons, output:{kind, ref}}`.
- A number that is not an approved lesson is refused by name (`LESSON_NOT_APPLICABLE`), never
  recorded.
- An agent that finds one wrongly applied reports a `wrongly_applied` confusion naming the output in
  `other.ref` (section 4). That marks the recorded application wrong in the same transaction, and a
  confusion naming an output with no recorded application is refused by name.

## 4. Confusion goes to the steward (BC-5)

`lesson_confusions` holds:
- the kind: `conflict` (with another lesson), `contradicts` (a requirement or design, named by key),
  `unclear`, or `wrongly_applied`;
- both sides, each in one sentence;
- the recommended resolution: `keep`, `edit` with a new sentence, or `retire`;
- who raised it and when, who settled it and when, the settlement and the steward's reason for it
  (`reason`), and when the steward last tried it and left it open (`tried_at`).

- **Report.** Agents report one with `POST /api/projects/:id/lessons/:n/confusions` (`project.write`).
  A steward run reports one through its door tool `steward_raise_lesson_confusion`. The Assistant
  reports one with `forge_lesson_confusion`, which goes straight to the store: no confirm card holds
  it, since no person agrees to it (`assistant/agreement/write-rule.ts`). The Lessons map says:
  stop, do not guess, report it, and go on without that lesson.
- **Hold.** Raising moves the lesson approved → held in the same transaction, and its knowledge entry
  turns to `injection: none`. From that moment no map names it and no search finds it. A lesson already held
  takes the new confusion beside the open one.
- **Settle.** The lessons pass settles each open confusion (`steward/lessons-review.ts`): the fast
  model reads both sides, the recommendation and the requirements and designs in the lesson's scope,
  and the steward keeps the lesson, edits it (its own sentence, or the recommended one), or retires it
  through `lessons/confusions.ts:decideConfusion`, with a reason kept on the confusion and, for a move,
  by the kernel. `keep` and `edit` move held → approved once no other confusion is open on it; a
  retirement settles every confusion still open on the lesson with the same reason. With no usable
  answer the lesson stays held and the confusion's `tried_at` moves to now (`gather.ts:deferConfusion`):
  each pass reads the open confusions least recently tried first, so a confusion that keeps failing
  goes behind the rest, on its own lesson as across lessons, and every one is reached within
  ⌈W / 10⌉ passes of W waiting. The time from report to settlement
  is the BC-8 figure. No Needs you decision, status row or page carries a lesson or a confusion.

## 5. A step that keeps erring reaches Forge (BC-6)

A lesson is knowledge, never an issue (owner's merge ruling, 2026-12-23; ISS-2096 E7; L-448). A lesson
about the app files nothing: it is served to the case it applies to. A process lesson is read by the
steward (`steward/lessons-step.ts`) once either condition below holds over its step's own corrections:
- The pass links a correction to a lesson approved before that correction was said (a repeat).
- A lesson's linked corrections reach 3.

The reading names which corrections say the step's output was wrong (a draft turned down only because a
newer version replaces it does not) and the Forge step they show still needs changing, if any. Only a
named step, over enough errors, is routed to Forge as feedback, once (`steward/lessons-checks.ts:fileChecks`,
kept as `routed_feedback_id`). Any other lesson stays knowledge: `step_read_at` keeps it from being read
again until a newer correction joins it, and the pass tallies it as `knowledge`.

A judge failing a criterion and a person's report triaged onto work are findings, the judging step
working: they count toward neither and are tallied as `findings` on the pass's outcome read. One event
said in the same words more than once counts once (`lessons/owed-checks.ts:owedOf`). A decline or triage of
an item the lessons pass filed is no correction (`feedback/correction.ts`), so it neither repeats a lesson
nor starts one.

## 6. Monthly figures (BC-8)

`lessons/month.ts:lessonsMonth` computes, for one project and one month:
- the corrections, by source, leaving out those the steward rejected, which it counts apart
  (`Rejected by the steward as not corrections: N`);
- the lessons approved;
- the repeats;
- the confusions, each with its time to settlement, and the open ones counted from their report.

**For agents to read.** Each lessons pass records this month's figures and the last month's as the
knowledge entry `lessons-month-<YYYY-MM>` (`lessons/month.ts:recordLessonsMonths`, written by
`knowledge/lesson-entries.ts:putLessonsMonthEntry`), kind `lesson`, `injection: on_demand`. That is
an existing agent read path, unchanged: every run preamble lists the project's `on_demand` slugs
under "Project guides (fetch on demand)" (`prompt/facts/resolve.ts`), and a run fetches one with
`forge-runner api projects/<projectId>/knowledge/<slug>`, the REST read
`GET /api/projects/:id/knowledge/:slug` or the MCP `forge_knowledge` tool. A new read door was not
added, and the always-injected lessons block was not used, because the figures are for an agent that
asks, not text every prompt should pay for.

- The body changes only when a figure does (an open confusion is listed with when it was raised, not
  its hours so far), and an unchanged body is not rewritten, so the entry keeps its vector.
- A month older than the last turns `injection: none`: out of every preamble, still readable by slug.
- The knowledge doors refuse a write to it by name (`KNOWLEDGE_LESSON_OWNED`). An entry of another
  kind already holding the slug is refused by name in the pass, never skipped.
- The pass reaches a project with a figure in this month or the last (a correction said, a lesson
  approved, a confusion raised or settled) even when nothing else waits there
  (`gather.ts:projectsWithLessonWork`).

No route serves the figures to a person and no screen shows them.

**A day's learning** (ISS-867). The daily review's brief (`masters/daily-review.ts:dailyReviewBrief`)
points the master at `GET /api/projects/:id/lessons/learned?since=&until=` (`lessons/learned.ts`,
`project.read`, a window of at most 31 days): the lessons approved in it, and each approved lesson
whose mistake was made again, a correction said after its approval and linked to it in the window.
Keys and slugs only; the master reads a sentence by its slug.

## 7. Migrations 0510 and 0522

0510 creates `corrections`, `lessons`, `lesson_applications` and `lesson_confusions`, and guards
`lessons.status` with the kernel (`forge_guard_status_column`). It seeds the event types
`mockup.transitioned` and `chat.replied`. The knowledge kind has no database CHECK, so `lesson` needs
no statement. Every table is new, so no existing row can fail a check.

It also widened `chat_proposals.kind` to `lesson_confusion` and added `lessons.retire_reason`,
`retire_proposed_at`, `kept_at` and `corrections.dismissed_at`, `dismissed_by`, all for a person's
act that REQ-50 r2 removed. 0522 takes them out or hands them to the steward, and deletes no row and
drops no value:

1. **Chat cards.** Each `lesson_confusion` card still pending is settled `declined`, the one settled
   status that claims no agreement, with the reason in `failure`. `decided_by` is the project's
   steward account where one was minted; otherwise it stays null and the reason says no steward is
   named. The kind CHECK then reads `kind IN (CHAT_PROPOSAL_KINDS) OR (kind IN (SETTLED_ONLY_KINDS)
   AND status <> 'pending')` (`db/schema-chat-proposals.ts`). This is not a full drop of the kind:
   a card already recorded, failed or declined is history no other kind represents, so a full drop
   would delete rows. Every new card is written pending, so the CHECK refuses any new one of that
   kind, keeps the history representable, and deletes nothing. No read serves those rows
   (`assistant/agreement/store.ts` reads only the kinds a chat holds now).
2. **The 30-day clock.** It now reads `approved_at` and `last_applied_at` alone. A row whose `kept_at`
   was later than both has it folded into `last_applied_at`, each named in a NOTICE, so no row's
   clock moves. Then `retire_reason`, `retire_proposed_at`, `kept_at` and `lessons_retire_chk` go.
3. **Dismissed corrections become rejected ones.** A correction that is not one is still a state, now
   the steward's to settle. `dismissed_at` and `dismissed_by` are renamed `rejected_at` and
   `rejected_by` with their values (the foreign key renamed with them), and `rejected_reason` is
   added. Each row a person dismissed keeps who and when, and its reason says a person dismissed it
   before the steward took corrections over. `corrections_rejected_chk` then holds a non-blank
   reason on every rejected row, and `corrections_unlinked_idx` is rebuilt
   `WHERE lesson_id IS NULL AND rejected_at IS NULL`.
4. **Confusions** gain `reason` and `tried_at` (section 4).

Each step is idempotent and runs under `lock_timeout`; the file's header carries the rollback.

## Honest costs

- **A gateway call on every chat reply.** Each person's message after an assistant turn is read by
  the fast model to decide whether it corrects the answer. A busy chat pays one small call per reply,
  and a missed correction (confidence under 0.7) is never kept.
- **A steward call every ten minutes per project with unheld corrections.** The grouping is a model
  judgement; a grouping that reads two corrections as one point proposes a lesson nobody meant, and
  only the steward's own review, a second model call per proposal, catches that. No person does.
- **A model settles every lesson.** Each proposal and each confusion costs one fast-model call per
  pass until it is settled, and a wrong settlement reaches every agent that reads it until one
  reports a confusion about it.
- **A model can reject a real correction.** A rejection is final: nothing re-reads a rejected row,
  so a correction the steward misread as noise never feeds a lesson. Its reason is kept on the row,
  and the month counts rejections, so a rising count is visible to an agent reading the figures.
- **A lesson costs a read.** The map is bounded, so a prompt does not grow with the lessons; an agent
  pays one read per lesson its work needs, and a lesson it does not read does not shape its output.
  The monthly figures add two slugs to the run preamble's on-demand list of a project with lesson
  work, never their text.
- **A held lesson is absent until the steward settles it.** A confusion withdraws the lesson from
  every map and search at once, so the error it fixed can come back while the gateway is down and the
  confusion waits for the next pass.
- **Agents report what they applied.** The `Lessons applied:` line is the agent's own claim; a lesson
  that shaped an output without being named is never counted, and an unused one may be retired.
