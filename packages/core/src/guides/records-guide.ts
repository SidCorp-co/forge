// The record tier of the capability-guide registry, split out of registry.ts on
// size grounds. Same shape, same consumers.
//
// Altitude (NT1): teach an agent where each thing it has to record belongs, so
// the comment thread stays readable by a person. Not the schema of each store —
// each store's own tool carries that.

import { DECISION_RECORD_FIELDS } from '@forge/contracts/record-events';
import { RECORD_DESTINATIONS, RECORD_GUIDE_SLUG } from '../messaging/record-screen.js';
import type { CoreGuide } from './types.js';

const route = (kind: string): string => `\`${RECORD_DESTINATIONS.get(kind) ?? ''}\``;

export const RECORDS_GUIDE: CoreGuide = {
  slug: RECORD_GUIDE_SLUG,
  audience: 'agent',
  title: 'What a comment is for, and where a record goes',
  index: { gives: 'comment vs structured record', when: 'you write a comment or a record' },
  summary:
    'A comment carries what a person wrote for a person to read; a structured record goes to the store its kind names, with the comment keeping the pointer back.',
  version: 3,
  body: `## What a comment is for, and where a record goes

A comment is prose a person reads. Everything else a run has to record has a store of its own, and
putting it in the comment body instead is how a thread ends up 99% machine content with a hundred
characters of human writing in it. Measured on forge-dev, 2026-09-20: on two of five recent issues
the person's share of the thread was 98 and 123 characters against 26,000 and 46,000 of fences.

### What goes where

| What you have | Where it goes | Format |
|---|---|---|
| A sentence a person needs to read | \`comments\` | prose, no fence, no field list. Say what happened and what it means |
| A verdict on an acceptance criterion | ${route('verdict')} → \`criterion_verdicts\` | \`{ criterion, verdict, reason?, identity?, evidence?, probe? }\`, one row per criterion judged |
| A step's handoff, per attempt | \`POST /api/issue-step-contexts\` → \`issue_step_contexts\` | the handoff payload, keyed \`(issue, step, attempt)\` |
| A run's own record — a review, a decision, a baseline, a correction, a finding | ${route('review')} → \`activity_log\` | a typed record event of one kind in the closed set; a kind outside it is refused \`EVENT_KIND_UNKNOWN\` |
| A transcript, a tool result, what the agent said | \`agent_session_turns\` | written by the session; never copied into a comment |
| A log, a diff, an evidence file | an attachment | the file, uploaded. A comment names it, does not paste it |
| A decision whose condition was met, or that no longer stands, so its hold ends | \`POST /api/issues/:id/events/:eventId/settle\` \`{ why, metBy?, outcome? }\` → a \`record.withdrawal\` carrying \`outcome\` (\`settled\`, or \`withdrawn\`) | the decision's author, a \`project.admin\`, or the judge with a verdict on the issue (\`DECISION_SETTLE_NOT_ALLOWED\`); \`metBy\` names a \`verdict\`, \`event\` or \`commit\`; a date-only \`until\` lapses by itself |
| A decision that should not stand — a probe, a mistake | \`POST /api/issues/:id/events/:eventId/withdraw\` \`{ reason }\` → a \`record.withdrawal\` | the writer, or a \`project.admin\`; the decision stays on record and stops being read as standing. A decision carries ${DECISION_RECORD_FIELDS.map((k) => `\`${k}\``).join(', ')} and nothing else (\`EVENT_FIELD_UNKNOWN\`) |
| Who moved this issue and when, and why it parked | \`kernel_transitions\`, and \`record.park\` on \`GET /api/issues/:id/events\` | written by core in the move's own transaction, never posted: a posted transition, park or verdict is refused \`EVENT_KIND_KERNEL_ONLY\` |
| A lesson a *different* issue would reuse | project memory (\`POST /api/memory\`) | one entry, natural key, refined not duplicated |
| Project prose — a rule, a build command, a guide | \`knowledge_entries\` | one slug, \`injection\` decides reach |

### Two rules

**A record and its human line are joined, not duplicated.** The structured row holds the fields;
the comment holds the sentence and names the record. Neither repeats the other.

**A fence in a comment is the smell.** A \` \\\`\\\`\\\`forge-record \` block in a comment body means a
record was serialised instead of stored. That is what the \`record-in-comment\` rule refuses — by
name, telling you the route for your record's own kind, never by a character count. A cap could not
tell a 4,000-character record from a 4,000-character explanation somebody wants, and an agent
meeting a cap splits across comments rather than writing less. \`COMMENT_BODY_MAX_CHARS\` is not the
lever and is not moved.

### The shapes a fence is read in

Two, and the parser takes either. The tag may sit on a line after the close, which is what the
\`forge\` CLI writes:

\`\`\`\`
\`\`\`forge-record
criterion: 13
verdict: skipped
\`\`\`

\`forge-record: verdict · contract 1\`
\`\`\`\`

or on the opening fence itself, which is where a markdown writer puts it:

\`\`\`\`
\`\`\`forge-record: verdict · contract 1
criterion: 13
verdict: skipped
\`\`\`
\`\`\`\`

A body that opens a \`forge-record\` fence and matches neither is refused at the write door under
\`record-fence-shape\`, naming what it read and showing a shape that is valid. An info string that
is not that tag, a fence that is never closed, a fence whose own tag is contradicted by a tag line
after it, and a fence that names no kind at all are the four that are refused. None of them is
stored silently: a comment meant to carry a record either carries one or is told it does not.

Every fence of a comment is read. Several \`verdict\` fences in one comment are all recorded; one
of any other kind beside other fences is refused under \`record-fence-several\`. Where one fence
is refused, the whole comment is, naming that fence (\`fence 2 of 3\`), and nothing of it is
recorded.

A fence written inside an enclosing fence is that fence's content and opens nothing, so a comment
quoting either shape as an example stays ordinary prose.

### What a verdict block names it was judged against

A verdict is a claim about a runtime at a moment. Each \`criterion\` line opens a block, and the
block names what that criterion was judged against before the next \`criterion\` line closes it:

- \`runtime: <a whole object id>\` — an identity something was observed serving. A verdict carrying
  one is weighed against a READING of what the project is serving, taken at the moment it is
  weighed: what its declared probes answer, never a commit stored on the issue. Until the issue's
  change is released that is the environment the project judges changes on (\`delivery.judgedOn\`);
  once it is released, or where the project names none, production. It stands where the
  reading names that identity, and where a fleet mid-rollout answers two it stands on either of
  them. Where the reading names something else, a served commit that holds it carries it: a
  release Forge recorded shipping no later than the one served says so, else what the source host
  answered the pipeline sweep, which asks once per served and judged pair and keeps the answer. It
  is superseded where what is served does not hold it, and it stops reading as earned; where nothing
  has said whether it does it reads \`unread\`: never superseded, and not earned until the host
  answers.
  Where the project declares no way to ask, or where what it declares answered nothing, the verdict
  reads as uncorroborated: a runtime witnessed it and nothing here could check that, which is
  weaker evidence than a checked reading and is earned all the same. Absence of a reading is not a
  failure. What a landing wrote down about a deployment is read by people and gates nothing. On a
  project that declares no production environment nothing runs that Forge observes, so a runtime
  there is refused at the write door under \`VERDICT_RUNTIME_UNOBSERVED\`, naming the commit at
  the issue's landing that a verdict names instead.
- \`commit: <at least seven hexadecimal characters>\` — a source that was read. It says which code
  was judged and never that the code was running, so a verdict carrying one and no runtime reads as
  unwitnessed, which is not earned either.
- \`design: <workflow flow or id> rev <n>\` — a workflow design revision this issue's project holds,
  for work that lands as a design rather than as commits, such as an issue whose project has no
  repository. It is weighed against that workflow's current revision and no serving reading: it
  stands while the workflow is still at that revision, is superseded once a later revision is
  written, and reads as unanchored where the project no longer holds the workflow.
- \`contract: <project slug>/<contract slug>@<version>\` — a contract version this issue's project
  recorded, for a criterion judged against the contract itself, such as a provider's contract test.
  It stands while that version is the contract's current one (the newest approved), is superseded
  once a later version is approved, and reads as unanchored where the project recorded no such
  version.
- \`runtime: <workflow id>@draft:<draft version>\` with \`environment: <key>\` — an unpublished
  storefront draft (an Autoflow workflow), judged on a non-production environment the project
  document declares. The id and version are the ones
  \`GET /api/projects/:id/integrations/storefront/target\` reports in
  \`workflows[]\`. A comment block names one workflow; \`POST /api/issues/:id/verdicts\` takes
  every workflow the criterion rests on as the \`identity\` \`{ kind: storefront_draft, workflows:
  [{ workflowId, draftVersion }, ...], environment }\`, each workflow once (\`{ kind:
  storefront_draft, workflowId, draftVersion, environment }\` for one). Forge reads every draft
  back from the project's storefront source each time the verdict is read or weighed, never
  trusting what it read when the verdict was written: corroborated while the source holds each
  draft version named, superseded once any one of them has moved, uncorroborated with the reason
  when one cannot be read. Only a corroborated draft
  on a project whose \`source.type\` is \`storefront\` counts toward the release hold, which earns
  neither a superseded nor an uncorroborated one.
- \`release: <version>\` — the release the app reported, on a project whose production declares no
  source probe: its releases are its agent's record by version and no commit is matched. It counts
  while that release, or a later one the record says carries it, is the newest the record holds,
  and on each release page that is or carries it. Refused as \`POST /api/issues/:id/verdicts\`
  refuses it: \`VERDICT_RELEASE_SHAPE\`, \`VERDICT_RELEASE_UNUSED\` (production reads its commit, or
  there is none) and \`VERDICT_RELEASE_UNKNOWN\` (no release recorded as shipped under it).

A block carrying a verdict and naming none of the six is refused at the write door under
\`verdict-identity\`, as is an identity not written as one and a \`runtime\` written as an
abbreviation. A \`design\` naming a workflow this issue's project does not hold, a revision that
workflow never held, or a workflow of another project is refused under \`verdict-design\`, which
names the flows or revisions that do exist. A \`contract\` naming another project's contract, or a
version this issue's project never recorded, is refused under \`verdict-contract\`, which names the
versions that were recorded. A verdict already stored naming neither reads as unanchored: nothing says where it
held, so nothing can say it still holds.

### Whose judgement a verdict block is

A block's \`judge:\` line names it: \`qa\` (QA on the running build) or \`review\` (the review
against the diff), as \`judge\` does at \`POST /api/issues/:id/verdicts\`. A block with no
\`judge:\` line is its recording run's own role's: a run declared \`--role reviewer\` records the
review's, any other QA's. A session id on the line (the plugin's \`Judge\` field) names the session
that wrote the block, not a judge, so the block is likewise its recording run's own role's. Any
other value is refused at the write door under \`verdict-judge\`,
quoting the line, and a judge that is not the recording run's role is refused
\`VERDICT_JUDGE_NOT_RUN_ROLE\`.

### What a verdict block cites, and whether it is still there

A verdict outlives the run that wrote it; the file it was taken from may not. Each \`evidence:\`
line of a block cites what that criterion's verdict was taken from, and a reader of the issue is
told what became of each one:

- \`held\` — the tracker holds an attachment under that name, on the issue or on one of its
  comments. It says the tracker HOLDS the file, not that the object store still has its bytes; a
  reader who follows it and finds otherwise is answered \`404 ATTACHMENT_FILE_MISSING\` rather than
  a blank.
- \`dangling\` — it is written as a file name and the tracker holds nothing under it. The verdict
  cites something nobody can open, so the criterion stops reading as earned and says which citation
  broke.
- \`unreachable\` — it is written as a path on the machine that wrote it. The tracker never held
  that file, so the citation could never have resolved for anyone else.
- \`elsewhere\` — a URL, an object id, or a path inside the repository. Named, outside what this
  check follows, and reported as not followed rather than read as resolved.

A block whose verdict was taken by looking — \`pass\`, \`fail\` or \`short\` — and which cites
nothing is refused at the write door under \`verdict-evidence\`, as is any citation written as a
machine-local path. \`skipped\` cites nothing because nobody looked, and is not refused for it.
Attach the file first and cite it by its name: an attachment written only to a run's scratch has
not been attached.

A block judging a criterion the design classes observable — \`pass\`, \`fail\` or \`short\` —
cites a screen clip of the run among its \`evidence:\` lines (a WebM or MP4 attached to this issue,
with its opening still beside it) by its name, its id or its download URL
(\`/api/attachments/:id/download\`, relative or whole), or carries a \`without-clip:\` line saying why none could show it. The \`why:\` line
says what was found and never stands in for it; a block with neither is refused
\`VERDICT_CLIP_REQUIRED\` (REQ-40 BC-4). One judging a server-side check cites, among its \`evidence:\`
lines, the capture of what was run inside the running server, attached to this issue; it owes no
clip, and a block citing no attachment is refused \`VERDICT_CAPTURE_REQUIRED\` (REQ-36 BC-21).

A fence is read only where it opens at the left margin, and the body is stored exactly as it was
written, so where you put the block is where it is read. Indent it at all — the four spaces of an
indented code block, or the one to three markdown would still call a fence — and it is prose, as a
blockquoted one is. An example belongs indented; a record does not.

### When the rule refuses and when it only warns

This section is about \`record-in-comment\`, the rule for a fence that DID parse. It does not
govern \`record-fence-shape\`: a fence carrying no record is refused whatever the caller declared,
because the dormancy below protects callers obeying a rule on another release clock and nobody
writes an unreadable fence on purpose.

The \`record-in-comment\` refusal is reachable only through a capability the caller declares in the
\`x-forge-capabilities\` request header: a client that sends \`record-route\` is saying it has
somewhere else to write, so a fence from it is a bug and is refused 400. A client that declares
nothing is written and answered with a warning carrying the same sentence. That is deliberate — the
writer lives in a second repo on a different release clock, and a refusal that landed before its
callers could obey would break every one of them on a deploy they did not ask for.`,
};
