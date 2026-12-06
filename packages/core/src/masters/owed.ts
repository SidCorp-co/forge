import { createHash } from 'node:crypto';
import { contentLanguageName } from '@forge/contracts/content-language';
import type { MasterMode } from '@forge/contracts/master-mode';
import type { MasterWork } from '@forge/contracts/master-verdict';
import {
  RELEASE_NAME_WORDS_MAX,
  RELEASE_NOTE_TITLE_WORDS_MAX,
} from '@forge/contracts/release-notes';
import type { ReleaseEndedRunHold } from '@forge/contracts/releases';
import { readAdmissibleIssues, readOwedComments } from '../devices/index.js';
import { type GuideSlug, guideCall } from '../guides/index.js';
import { agrees } from '../lib/plural.js';
import { admissibleLine, type RunSlotsNow, runSlotsOf, slotsFull } from './admissible-line.js';
import { lastFinishedPassStart } from './last-pass.js';
import { rememberWorkLines, workLinesAt } from './work-lines-seen.js';
import { type AnswerOwed, answersLine } from './owed-answers.js';
import { casesLine } from './owed-cases.js';
import { confirmsLine } from './owed-confirms.js';
import { approvalsLine, returnedLine } from './owed-designs.js';
import {
  carriersLine,
  intakeFailuresLine,
  requestsLine,
  unhandledRoomLine,
} from './owed-drafts.js';
import { liveChecksLine, readLiveChecks } from './owed-live-checks.js';
import {
  endedRunHoldsWork,
  recordingsLine,
  releaseHoldsLine,
  releasesLine,
  releasesTheMasterNames,
} from './owed-release-gate.js';
import { reviewsLine } from './owed-reviews.js';
import { ruleFindingsLine } from './owed-rules.js';
import { standingActsDue, standingActsLine, standingActsWork } from './owed-standings.js';
import { stewardAsksLine } from './owed-steward-asks.js';
import { type TriageOwed, triagesLine, triagesTheMasterTakes } from './owed-triages.js';
import { DIRECT_NUDGE, DIRECT_ORDER, NUDGE } from './pass-order.js';
import {
  type AgentConfirmOwed,
  type CaseOwed,
  type DesignApprovalOwed,
  type FilingOwed,
  type FilingRecordOwed,
  type LiveCheckOwed,
  type LiveCheckWaiting,
  type MarkOwed,
  mastersPorts,
  type ReleaseActOwed,
  type ReleaseHoldOwed,
  type ReleaseMergeOwed,
  type ReviewOwed,
  type RuleFindingOwed,
  type StandingActOwed,
  type StewardAsk,
  type UnhandledRoomMessages,
  type WaitingRequest,
} from './ports.js';
import type { OwedWait } from './verdict.js';

/** The work, beside every act of it a release or an item waits on the master for (ISS-1278). */
type MasterRead = {
  work: MasterWork;
  waits: OwedWait[];
  /** How many lines of work are new since the nudge the box echoed; null where that nudge's work is not known (ISS-1632). */
  added: number | null;
};

/** The edge kind that gates dispatch, the one whose blocker's state changes what a master can take. */
const GATING_KIND = 'blocks';

type Admissible = Awaited<ReturnType<typeof readAdmissibleIssues>>['items'][number];

/** Everything a project's master is owed besides its admissible issues, as one read. */
interface Owed {
  designs: { workflowId: string; flow: string; revision: number }[];
  /** Proposed designs the master decides, each owed its approval or return (ISS-1158). */
  designApprovals: DesignApprovalOwed[];
  revisions: { key: string; revision: number }[];
  breakdowns: { key: string; overdue: boolean }[];
  /** Each naming its proposed feedback_triage suggestion, where the master's credential can act on it (ISS-1132, ISS-1273). */
  triages: TriageOwed[];
  /** Shipped feedback items an agent of this project reported, each owing that agent's confirm (REQ-66 BC-8). */
  confirms: AgentConfirmOwed[];
  comments: { issueKey: string; commentId: string }[];
  documents: { id: string; number: string | null }[];
  builderRuns: { id: string; ecosystem: string }[];
  releaseNotes: { issueId: string; key: string }[];
  /** Notes written but not in the content language, or carrying an engineer's reference. */
  warnedNotes: { issueId: string; key: string; release: string | null; problems: string[] }[];
  /** Releases drafted, or cut and not yet out, that carry no name and summary, where the master names them. */
  unnamedReleases: { version: string }[];
  /** Accepted change-request releases waiting on their next merge, which only the master makes (REQ-71 BC-4). */
  releaseMerges: ReleaseMergeOwed[];
  /** Running releases the project requires approval for, with no request asked (ISS-591). */
  releaseApprovals: { runId: string; version: string | null }[];
  /** Every act a release's standing names the master for, read from the release page (ISS-1058, ISS-1278). */
  releaseActs: ReleaseActOwed[];
  /** Every act an open issue's, requirement's, feedback item's or workflow's standing names the master for (ISS-1278). */
  standingActs: StandingActOwed[];
  /** Park questions answered since the master's last finished pass began, with what each did. */
  answers: AnswerOwed[];
  /** What the steward asked the master to act on, each standing until its item's standing moves. */
  stewardAsks: StewardAsk[];
  /** Open questions owed to the master or a peer agent, oldest first (REQ-79 BC-14). */
  questions: { id: string; on: string | null }[];
  /** `in_progress` issues the wedge pass left because their work landed, owed their move to `awaiting_release` (ISS-564). */
  landedWork: {
    issueId: string;
    key: string;
    commit: string | null;
    mergedAt: string;
    status: 'in_progress' | 'open';
  }[];
  /** `in_progress` issues the wedge pass found nothing holding and left where they stand, each owed a decision (ISS-1104). */
  wedgedWork: { issueId: string; key: string; since: string }[];
  /** Issues a merged change request delivered that hold no merged mark, owed the mark (ISS-774). */
  marks: MarkOwed[];
  /** Merges into the default branch delivering no issue, owed an issue (REQ-76 BC-8, ISS-774). */
  filings: FilingOwed[];
  /** Drafts filed for such a merge and marked at it, owed their record on the release that ships it. */
  recordings: FilingRecordOwed[];
  /**
   * Requests a person left waiting — a draft issue they filed, a draft requirement proposed from a
   * chat — owed to the master only where the project's gate `master_admitted_only` is off (REQ-76 BC-9).
   */
  requests: WaitingRequest[];
  /** Drafts a feedback triage routed an item to, whoever filed them: master work under any profile (ISS-840). */
  carriers: { key: string }[];
  /** Draft requirements whose intake draft failed for good, each with its code (ISS-772). */
  intakeFailures: { key: string; code: string }[];
  /** Member messages a room could not take in the last day, per room and cause (ISS-1046). */
  unhandledRoomMessages?: UnhandledRoomMessages[];
  cases?: CaseOwed[];
  ruleFindings?: RuleFindingOwed[];
  reviews: ReviewOwed[];
  /** Issues the latest shipped release closed, each owing its live verdict (ISS-1200). */
  liveChecks: LiveCheckOwed[];
  /** Live checks no judge can get in to take, each waiting on a person: said, never counted (FB-611). */
  liveChecksWaiting?: LiveCheckWaiting[];
  /** Release holds on waiting issues whose act is the master's, each named with its command (ISS-888). */
  releaseHolds: ReleaseHoldOwed[];
  /** Ended release runs still claiming gate issues no roster carries, each with its act (ISS-961). */
  endedRunHolds: ReleaseEndedRunHold[];
  /** The project's content language tag, which a release note is written in. */
  contentLanguage: string;
}

/** A line names the guide that holds its method by slug, never restates it (REQ-23 BC-2). */
const method = (slug: GuideSlug) => `\`${guideCall(slug)}\``;

/** REQ-79 BC-14: a decision outside strict is the master's, and no person's Needs you lists it. */
function questionsLine(questions: Owed['questions']): string {
  if (questions.length === 0) return '';
  const named = questions.map((q) => (q.on ? `${q.id} on ${q.on}` : q.id));
  return ` ${questions.length} question${agrees(questions.length, ' is', 's are')} owed by you or a peer agent, not a person (${named.join('; ')}): read each (\`forge-runner api questions/<id>\`), then decide it and answer at \`forge-runner api questions/<id>/answer -X POST\` with the round it is on and one of its options or a text (\`{"round":<n>,"optionId":"<id>"}\`, or \`"text"\` where the round asks for text, or both where the option chosen \`takesText\`); \`note\` travels only on a channel gate's or a steward decision's question and is refused \`QUESTION_NOTE_NOT_TAKEN\` on any other, so record your reason there as a decision on the issue it stands on (\`forge-runner api issues/<id>/events -X POST\` with \`{"kind":"decision","contract":1,"fields":[{"key":"decision","value":"…"},{"key":"why","value":"…"}]}\`); or void it with its \`reason\` (\`forge-runner api questions/<id>/void -X POST\`); ${method('pipeline-and-issue-lifecycle')} (Who answers) is how.`;
}

/** Landed work nothing holds: no status moves by itself, so the master makes the move its run did not. */
function landedWorkLine(all: Owed['landedWork']): string {
  const filed = all.filter((l) => l.status === 'open');
  const landed = all.filter((l) => l.status === 'in_progress');
  return wedgeLandedLine(landed) + mergeFiledLine(filed);
}

/** ISS-774: what the host reported merged and no Forge record carries; Forge writes neither, the master does. */
function mergesLine(marks: MarkOwed[], filings: FilingOwed[]): string {
  let line = '';
  if (marks.length > 0) {
    const keys = marks.map((m) => `${m.key} ${m.issueId}: !${m.number} at ${m.commit}`);
    line += ` ${marks.length} issue${agrees(marks.length, '', 's')} ${agrees(marks.length, 'was', 'were')} delivered by a change request the host reports merged, and no merged mark records ${agrees(marks.length, 'it', 'them')} (${keys.join('; ')}): Forge does not write a mark from the host's report. Check the merge is this issue's work, then mark it (\`forge-runner api issues/<id>/merge -X POST -d '{"commit":"<sha>","target":"<branch>"}'\`), as ${method('issue-flow')} (Land, mark, move) says; where its run still holds it, the run marks it.`;
  }
  if (filings.length > 0) {
    const merges = filings.map((f) => `!${f.number} at ${f.commit} "${f.title}"`);
    line += ` ${filings.length} merge${agrees(filings.length, '', 's')} into the default branch name${agrees(filings.length, 's', '')} no issue (${merges.join('; ')}), and this project's gate profile lets code come first (gate issue_before_code off): file the issue for each merge (\`forge-runner api projects/<projectId>/issues -X POST\`) with the title and release note it ships under, then mark it merged at that commit (\`forge-runner api issues/<id>/merge -X POST -d '{"commit":"<sha>","target":"<branch>"}'\`), as ${method('issue-flow')} (Land, mark, move) says. The mark takes a merge listed here as the landing of the one issue of this project that answers it, though its commit names no issue, and that mark answers this; a merge that ages out of this list while its filing is in flight is still taken. Once a release has shipped that merge, record it on that release (\`forge-runner api projects/<projectId>/shipped-in-records -X POST -d '{"issueId":"<id>","version":"<version>","evidence":"<git>"}'\`), which checks the release's commit contains it and closes the issue from \`draft\`. Where a merge's commit names an issue after all, that issue's mark answers it instead: a commit naming one issue is never another's landing.`;
  }
  return line;
}

/** REQ-76 BC-8: an issue a merge filed under a profile that lets code come first, owed its claim and move. */
function mergeFiledLine(filed: Owed['landedWork']): string {
  if (filed.length === 0) return '';
  const keys = filed.map((l) => `${l.key} ${l.issueId}${l.commit ? ` at ${l.commit}` : ''}`);
  return ` ${filed.length} issue${agrees(filed.length, '', 's')} Forge filed from a merge naming no issue ${agrees(filed.length, 'sits', 'sit')} at \`open\` with ${agrees(filed.length, 'its', 'their')} landing already recorded (${keys.join('; ')}): this project's gate profile lets code come first (gate issue_before_code off). Read what each merge changed and give the issue the title and release note it ships under, then claim it as you claim any issue and move it \`in_progress\` → \`awaiting_release\` (\`forge-runner api issues/<id>/transition -X POST -d '{"toStatus":"awaiting_release","reason":"<the commit it landed>"}'\`); a release ships and closes it.`;
}

/** Unlanded work nothing holds: the wedge pass moved none of it, so whether it is held or lost is the master's call. */
function wedgedWorkLine(wedged: Owed['wedgedWork']): string {
  if (wedged.length === 0) return '';
  const keys = wedged.map((w) => `${w.key} ${w.issueId} since ${w.since}`);
  return ` ${wedged.length} issue${agrees(wedged.length, ' sits', 's sit')} at \`in_progress\` with no job, run or live lease on ${agrees(wedged.length, 'it', 'them')} and no landing (${keys.join('; ')}): the reconciler moved none of ${agrees(wedged.length, 'it', 'them')}. Decide each: hand it back for the next dispatch (\`forge-runner api issues/<id>/transition -X POST -d '{"toStatus":"open","recovery":true,"reason":"<why>"}'\`), hold it (\`forge-runner api issues/<id>/transition -X POST -d '{"toStatus":"on_hold","reason":"<why, and what ends the hold>"}'\`), or claim it and carry it on; a run working it renews its lease. ${method('pipeline-and-issue-lifecycle')} holds the recovery move.`;
}

function wedgeLandedLine(landed: Owed['landedWork']): string {
  if (landed.length === 0) return '';
  const keys = landed.map((l) => `${l.key} ${l.issueId}${l.commit ? ` at ${l.commit}` : ''}`);
  return ` ${landed.length} issue${agrees(landed.length, ' sits', 's sit')} at \`in_progress\` with ${agrees(landed.length, 'its', 'their')} work landed and nothing holding ${agrees(landed.length, 'it', 'them')} (${keys.join('; ')}): the reconciler left each there rather than hand it back. Check that the mark is this work, then move it on (\`forge-runner api issues/<id>/transition -X POST -d '{"toStatus":"awaiting_release","reason":"<the commit it landed>"}'\`), as ${method('issue-flow')} (Land, mark, move) says; a mark that is not this work is cleared (\`forge-runner api issues/<id>/merge -X DELETE\`), and the issue is then yours to hand back or carry on.`;
}

/** The sentence a nudge or a first brief carries for what is owed besides issues; empty when nothing is. */
export function owedLine(owed: Owed): string {
  let line =
    casesLine(owed.cases) +
    ruleFindingsLine(owed.ruleFindings) +
    returnedLine(owed) +
    approvalsLine(owed.designApprovals) +
    answersLine(owed.answers) +
    stewardAsksLine(owed.stewardAsks) +
    questionsLine(owed.questions) +
    landedWorkLine(owed.landedWork) +
    wedgedWorkLine(owed.wedgedWork) +
    mergesLine(owed.marks, owed.filings) +
    recordingsLine(owed.recordings) +
    releaseHoldsLine(owed.releaseHolds, owed.endedRunHolds) +
    confirmsLine(owed.confirms) +
    requestsLine(owed.requests) +
    carriersLine(owed.carriers) +
    intakeFailuresLine(owed.intakeFailures) +
    unhandledRoomLine(owed.unhandledRoomMessages) +
    reviewsLine(owed.reviews) +
    liveChecksLine(owed.liveChecks, owed.liveChecksWaiting) +
    standingActsLine(owed.standingActs);
  const {
    breakdowns,
    triages,
    comments,
    documents,
    builderRuns,
    releaseNotes,
    warnedNotes,
    contentLanguage,
  } = owed;
  if (breakdowns.length > 0) {
    const keys = breakdowns.map((b) => (b.overdue ? `${b.key} overdue` : b.key));
    line += ` ${breakdowns.length} agreed requirement${agrees(breakdowns.length, ' has', 's have')} no breakdown yet (${keys.join(', ')}): read each (\`forge-runner api projects/<id>/requirements/<key>\`) and propose its breakdown as a suggestion, as ${method('suggestions')} says; an overdue one is past its breakdown SLA. One whose capability already shipped owes no verifying issue: judge each criterion at the requirement instead (\`forge-runner api projects/<id>/requirements/<key>/verdicts -X POST\`).`;
  }
  line += triagesLine(triages);
  if (comments.length > 0) {
    // a question is cleared only by a reply threaded under it (devices/comment-inbox.ts), so each
    // is named with the comment id the reply's parentId takes
    const keys = comments.map((c) => `${c.issueKey} comment ${c.commentId}`);
    line += ` A person is owed a reply on ${comments.length} issue${agrees(comments.length, '', 's')} (${keys.join(', ')}): read each thread (\`forge-runner api issues/<id>/comments\`), and reply in that comment's thread (\`forge-runner api issues/<id>/comments -X POST\` with \`parentId\` set to the comment id), as ${method('ecosystem-inbox')} (Issue comments) says.`;
  }
  if (documents.length > 0) {
    const numbers = documents.map((d) => d.number ?? d.id);
    line += ` The ecosystem channel owes ${documents.length} repl${agrees(documents.length, 'y', 'ies')} (${numbers.join(', ')}): list them (\`forge-runner api projects/<projectId>/channel/unanswered\`), read each (\`forge-runner api projects/<projectId>/channel/documents/<number>\`), and ${method('ecosystem-inbox')} is how to work them.`;
  }
  if (builderRuns.length > 0) {
    line += ` ${builderRuns.length} ecosystem builder run${agrees(builderRuns.length, ' is', 's are')} open (${builderRuns.map((r) => r.id).join(', ')}): \`forge-runner api projects/<projectId>/builder-runs\` lists them, and ${method('ecosystem-inbox')} is how to work one.`;
  }
  if (releaseNotes.length > 0) {
    const keys = releaseNotes.map((r) => `${r.key} ${r.issueId}`);
    line += ` ${releaseNotes.length} issue${agrees(releaseNotes.length, ' waits', 's wait')} at the release gate with no release note (${keys.join(', ')}): on a strict project the next release refuses to carry ${agrees(releaseNotes.length, 'it', 'them')} (\`RELEASE_RECORD_MISSING\`), and on any other it drafts each from its issue's title for you to rewrite. Read each issue and what it shipped, then write its note (\`forge-runner api issues/<id> -X PATCH -d '{"releaseNotes":{"section":"Added","title":"<the change's short name, at most ${RELEASE_NOTE_TITLE_WORDS_MAX} words>","userFacing":"<the one plain sentence a user would read, in ${contentLanguageName(contentLanguage)}>"}}'\`), as ${method('issue-flow')} (Land, mark, move) says, its sections, \`adminSteps\` and \`Skip\` included; the project's content language is ${contentLanguageName(contentLanguage)} (\`${contentLanguage}\`), so the note is written in it whatever language the issue or its commits are in.`;
  }
  if (warnedNotes.length > 0) {
    const keys = warnedNotes.map(
      (n) =>
        `${n.key} ${n.issueId}${n.release ? ` in release ${n.release}` : ''} (${n.problems.join('; ')})`,
    );
    line += ` ${warnedNotes.length} release note${agrees(warnedNotes.length, '', 's')} waiting to ship ${agrees(warnedNotes.length, 'reads', 'read')} wrong to a user (${keys.join(', ')}): rewrite each in ${contentLanguageName(contentLanguage)} so the problem named goes (\`forge-runner api issues/<id> -X PATCH -d '{"releaseNotes":{"section":"<the same section>","title":"<its short name, at most ${RELEASE_NOTE_TITLE_WORDS_MAX} words>","userFacing":"<the sentence>"}}'\`), as ${method('issue-flow')} (Land, mark, move) says a note reads, moving the engineering detail to \`technical\`; this is a reader aid, the release is not refused for it, but a note that needs a short title or one sentence stays off its release page until it has them.`;
  }
  if (owed.unnamedReleases.length > 0) {
    const versions = owed.unnamedReleases.map((r) => r.version);
    line += ` ${versions.length} release${agrees(versions.length, '', 's')} drafted or cut ${agrees(versions.length, 'has', 'have')} no name (${versions.join(', ')}), so ${agrees(versions.length, 'its page opens', 'their pages open')} on a bare version: read what each carries (\`forge-runner api projects/<projectId>/releases/<version>\`), then name it (\`forge-runner api projects/<projectId>/releases/<version>/naming -X PUT -d '{"name":"<a few words, at most ${RELEASE_NAME_WORDS_MAX}>","summary":"<two or three sentences on what it brings its users, in ${contentLanguageName(contentLanguage)}>"}'\`); a draft's name carries through its cut, and a cut can carry both as \`name\` and \`summary\`.`;
  }
  return line + releasesLine(owed.releaseActs, owed.releaseApprovals, owed.releaseMerges);
}

function count(owed: Owed): number {
  const { contentLanguage: _language, liveChecksWaiting: _waiting, ...lists } = owed;
  return Object.values(lists).reduce((n, items) => n + items.length, 0);
}

/** Each owed list's items as the digest names them: the line an item is, or the lines (an ended run's issues). */
type ItemOf<T> = T extends readonly (infer I)[] ? I : never;
type OwedKeys = {
  [K in keyof Owed]?: (item: ItemOf<NonNullable<Owed[K]>>) => string | string[];
};
const OWED_KEYS: OwedKeys = {
  designs: (d) => `design:${d.workflowId}#r${d.revision}`,
  designApprovals: (d) => `design-approval:${d.workflowId}#r${d.revision}`,
  revisions: (r) => `revision:${r.key}#r${r.revision}`,
  breakdowns: (b) => `breakdown:${b.key}`,
  triages: (t) => `triage:${t.key}${t.proposed ? `|${t.proposed}:${t.act}` : ''}`,
  confirms: (c) => `confirm:${c.feedbackId}`,
  comments: (c) => `comment:${c.commentId}`,
  answers: (a) => `answer:${a.questionId}|${a.outcome?.kind ?? ''}`,
  stewardAsks: (a) => `steward-ask:${a.actId}`,
  questions: (q) => `question:${q.id}`,
  landedWork: (l) => `landed-work:${l.issueId}|${l.mergedAt}`,
  wedgedWork: (w) => `wedged-work:${w.issueId}|${w.since}`,
  marks: (m) => `mark:${m.issueId}|${m.commit}`,
  filings: (f) => `filing:${f.commit}`,
  recordings: (r) => `filing-record:${r.issueId}|${r.release ?? ''}`,
  requests: (r) => `request:${r.kind}:${r.key}`,
  carriers: (c) => `carrier:${c.key}`,
  intakeFailures: (f) => `intake-failed:${f.key}|${f.code}`,
  unhandledRoomMessages: (u) => `room-unhandled:${u.rid}|${u.code}`,
  cases: (c) => `case:${c.id}|${c.why}|${c.messages}`,
  ruleFindings: (r) => `rule-card:${r.slug}`,
  reviews: (r) => `review:${r.issueId}|${r.status}|${r.criteria.join(',')}`,
  liveChecks: (c) => `live-check:${c.version}|${c.issueId}`,
  releaseHolds: (h) => `release-hold:${h.issueId}|${h.code}`,
  endedRunHolds: (h) => endedRunHoldsWork([h]),
  documents: (d) => `document:${d.id}`,
  builderRuns: (r) => `builder-run:${r.id}`,
  // the gate's identity: the reason and the issue it names, so a note owed reads the same every sweep
  releaseNotes: (r) => `release-note:${r.issueId}`,
  warnedNotes: (n) => `warned-note:${n.issueId}|${n.problems.join(';')}`,
  // the next merge, so each merge made moves the digest and the master is asked for the one after
  releaseMerges: (m) => `release-merge:${m.runId}|${m.next.number}`,
  releaseApprovals: (r) => `release-approval:${r.runId}`,
  releaseActs: (a) => `release-act:${a.version}|${a.key}`,
  standingActs: (a) => standingActsWork([a])[0] ?? '',
};

const issueLine = (a: Admissible): string => {
  const gates = a.relations
    .filter((r) => r.kind === GATING_KIND)
    .map((r) => `${r.dependsOnKey ?? ''}|${r.blockerStatus ?? ''}`)
    .sort();
  return `issue:${a.issueId}|${a.status}|${gates.join(';')}`;
};

const SLOT_WAIT_LINE = 'run-slots:full';
/** A slot freeing is a child run ending: the line that said the slots were full leaving is a change, not a removal. */
const SLOT_FREED = 'run-slots:freed';

function addedSince(before: readonly string[], lines: readonly string[]): Set<string> {
  const had = new Set(before);
  const now = new Set(lines);
  const added = new Set(lines.filter((l) => !had.has(l)));
  if (had.has(SLOT_WAIT_LINE) && !now.has(SLOT_WAIT_LINE)) added.add(SLOT_FREED);
  return added;
}

const keysOf = (list: readonly unknown[] | undefined, key: (i: never) => string | string[]) =>
  (list ?? []).flatMap((i) => key(i as never));

/** One line per thing a master is owed, so the digest moves exactly when the work does. */
export function workLines(admissible: Admissible[], owed: Owed, slotWait: boolean): string[] {
  const wait = slotWait ? [SLOT_WAIT_LINE] : [];
  const ids = Object.entries(OWED_KEYS).flatMap(([list, key]) =>
    keysOf(owed[list as keyof Owed] as readonly unknown[] | undefined, key as never),
  );
  return [...wait, ...admissible.map(issueLine), ...ids].sort();
}

/**
 * The owed work cut to the items whose line is in `added` (ISS-1632): what a delta nudge names. A list
 * the digest does not key (a standing, unkeyed item) is left out, since it never moves a pass; an
 * ended run keeps only the issues that are new.
 */
export function onlyAdded(owed: Owed, added: ReadonlySet<string>): Owed {
  const out: Record<string, unknown> = { ...owed };
  for (const list of Object.keys(owed) as (keyof Owed)[]) {
    const value = owed[list];
    if (!Array.isArray(value)) continue;
    const key = OWED_KEYS[list] as ((i: never) => string | string[]) | undefined;
    if (!key) {
      out[list] = [];
      continue;
    }
    out[list] = value.filter((i) => [key(i as never)].flat().some((k) => added.has(k)));
    if (list === 'endedRunHolds') {
      out[list] = (value as ReleaseEndedRunHold[])
        .map((h) => ({
          ...h,
          issues: h.issues.filter((i) => added.has(`ended-run-hold:${h.runId}|${h.act}|${i.issueId}`)),
        }))
        .filter((h) => h.issues.length > 0);
    }
  }
  return out as unknown as Owed;
}

/** The work's digest, equality only; `slotWait` moves it as the rows wait or a slot frees (ISS-1297). */
export function workDigest(admissible: Admissible[], owed: Owed, slotWait = false): string {
  const hash = createHash('sha256');
  for (const line of workLines(admissible, owed, slotWait)) hash.update(`${line}\n`);
  return hash.digest('hex').slice(0, 32);
}

/**
 * REQ-13 BC-1: what the master writes onto this project's records is in its content language, not
 * the language this nudge is written in; said on every nudge where that language is not English.
 */
export function contentLanguageLine(tag: string): string {
  if (tag.toLowerCase().split('-')[0] === 'en') return '';
  const name = contentLanguageName(tag);
  return ` Write everything you put on this project's records in ${name} (\`${tag}\`): comments and replies, decision records, questions to a person, triage text, suggestions, plans and release notes, and the briefs you give a run so its records are too. Code, identifiers, commit messages and branch names stay English.`;
}

/**
 * The work a project's master is owed, composed into what a pass is asked about. Under `direct` the
 * pass is told to build rather than dispatch, and a new pane's first brief is told the same, since a
 * pane placed for issues alone is otherwise briefed with no line of core's at all.
 */
export function masterWork(
  admissible: Admissible[],
  owed: Owed,
  mode: MasterMode,
  slots: RunSlotsNow,
  before: readonly string[] | null = null,
): MasterWork {
  const owedCount = count(owed);
  const line = owedLine(owed);
  const only = admissible.length === 1 && owedCount === 0 ? admissible[0] : undefined;
  const direct = mode === 'direct';
  const slotWait = direct && admissible.length > 0 && slotsFull(slots);
  return {
    admissible: admissible.length,
    owed: owedCount,
    liveChecks: owed.liveChecks.length,
    digest: workDigest(admissible, owed, slotWait),
    nudge:
      before === null
        ? `${direct ? `${DIRECT_NUDGE}${admissibleLine(admissible, slots)}` : NUDGE}${line}${contentLanguageLine(owed.contentLanguage)}`
        : deltaNudge(admissible, owed, direct, slots, slotWait, before),
    owedLine: direct ? `${DIRECT_ORDER}${admissibleLine(admissible, slots)}${line}` : line,
    issueKey: only?.issueKey ?? null,
  };
}

/**
 * The nudge to a pane that already holds the standing method (ISS-1632, REQ-122 BC-2): only what is
 * new since the work its last nudge was about. The method is named by its guide, never typed again.
 */
function deltaNudge(
  admissible: Admissible[],
  owed: Owed,
  direct: boolean,
  slots: RunSlotsNow,
  slotWait: boolean,
  before: readonly string[],
): string {
  const added = addedSince(before, workLines(admissible, owed, slotWait));
  if (added.size === 0) return 'Pass. Nothing is new since your last pass.';
  const newIssues = admissible.filter((a) => added.has(issueLine(a)));
  const issues =
    newIssues.length > 0 || added.has(SLOT_WAIT_LINE) || added.has(SLOT_FREED)
      ? admissibleLine(direct ? admissible : newIssues, slots)
      : '';
  return `Pass. New since your last pass (the method you hold stands, ${method('dispatch')}):${issues}${owedLine(onlyAdded(owed, added))}`;
}

/**
 * Everything a project's master on `deviceId` is owed this sweep: the issues it could open a wave
 * over, and the channel, threads, requirements, feedback (a triage, or an agent reporter's confirm), returned
 * designs, release notes, the release holds whose act is its own, the reviews an independent
 * judge owes that owe it a turn, and the live verdicts its latest shipped release owes.
 * A read that fails fails the verdict, which the box says and acts on nothing: none is skipped.
 */
export async function readMasterWork(
  deviceId: string,
  projectId: string,
  lastDigest: string | null = null,
): Promise<MasterRead> {
  const ports = mastersPorts();
  const [
    admissible,
    comments,
    channel,
    breakdowns,
    revisions,
    triages,
    confirms,
    designs,
    designApprovals,
    releaseNotes,
    unnamedReleases,
    contentLanguage,
    stewardAsks,
    questions,
    releaseMerges,
    releaseApprovals,
    landedWork,
    wedgedWork,
    merges,
    releaseActs,
    standings,
    slots,
  ] = await Promise.all([
    readAdmissibleIssues({ deviceId, projectId }),
    readOwedComments(projectId),
    ports.channelOwed(projectId),
    ports.breakdownsOwed(projectId),
    ports.revisionsOwed(projectId),
    triagesTheMasterTakes(projectId),
    ports.confirmsOwed(projectId),
    ports.designsOwed(projectId),
    ports.designApprovalsOwed(projectId),
    ports.releaseNotesOwed(projectId),
    releasesTheMasterNames(projectId),
    ports.contentLanguageOf(projectId),
    ports.stewardAsks(projectId),
    ports.questionsOwed(projectId),
    ports.releaseMergesOwed(projectId),
    ports.releaseApprovalsOwed(projectId),
    ports.landedWorkOwed(projectId),
    ports.wedgedWorkOwed(projectId),
    ports.mergesOwed(projectId),
    ports.releaseActsOwed(projectId),
    ports.masterStandingsOwed(projectId),
    runSlotsOf(deviceId, projectId),
  ]);
  const held = new Set(await ports.breakdownsHeldBySteward(projectId));
  const carriers = await ports.draftCarriersWaiting(projectId);
  const intakeFailures = await ports.intakeFailuresOwed(projectId);
  const unhandledRoomMessages = (await ports.unhandledRoomMessagesOwed?.(projectId)) ?? [];
  const reviews = await ports.reviewsOwed(projectId);
  const liveChecks = await readLiveChecks(projectId);
  const releaseHolds = await ports.releaseHoldsOwed(projectId);
  const endedRunHolds = await ports.endedRunHolds(projectId);
  const carried = new Set(carriers.map((c) => c.key));
  const admittedOnly = (await ports.masterGate(projectId)).mode === 'enforce';
  const requests = (admittedOnly ? [] : await ports.requestsWaiting(projectId)).filter(
    (r) => r.kind !== 'issue' || !carried.has(r.key),
  );
  const breakdownsDue = breakdowns.filter((b) => !held.has(b.key));
  const warnedNotes = await ports.releaseNotesWarned(projectId, contentLanguage);
  const lastPass = await lastFinishedPassStart(projectId);
  const answers = lastPass ? await ports.answersSince(projectId, lastPass) : [];
  const mode = await ports.masterMode(projectId);
  // the lists that name an item's own act: a standing act on an item one of them names is named there
  const naming = { requests, carriers, triages, confirms, revisions, intakeFailures, designs };
  const standingDue = standingActsDue(standings.acts, admittedOnly, {
    ...naming,
    ...{ designApprovals, breakdownsDue, releaseNotes, warnedNotes, marks: merges.marks },
    ...{ landedWork, wedgedWork, releaseHolds, reviews },
  });
  const before = lastDigest === null ? null : workLinesAt(projectId, lastDigest);
  const admissibleNow = admissible.items.filter((a) => !standings.heldIssues.has(a.issueId));
  const owedNow: Owed = {
    designs,
    designApprovals,
    revisions,
    breakdowns: breakdownsDue,
    triages,
    confirms,
    comments: comments.items,
    documents: channel.documents,
    builderRuns: channel.builderRuns,
    releaseNotes,
    warnedNotes,
    unnamedReleases,
    releaseMerges,
    releaseApprovals,
    releaseActs,
    standingActs: standingDue,
    answers,
    stewardAsks,
    questions,
    landedWork,
    wedgedWork,
    marks: merges.marks,
    filings: merges.filings,
    recordings: merges.recordings,
    requests,
    carriers,
    intakeFailures,
    unhandledRoomMessages,
    cases: (await ports.casesOwed?.(projectId)) ?? [],
    ruleFindings: (await ports.ruleFindingsOwed?.(projectId)) ?? [],
    reviews,
    ...liveChecks,
    releaseHolds,
    endedRunHolds,
    contentLanguage,
  };
  // a row the master passed over with a decision that still holds is off the line (ISS-1297)
  const work = masterWork(admissibleNow, owedNow, mode, slots, before);
  const slotWait = mode === 'direct' && admissibleNow.length > 0 && slotsFull(slots);
  const lines = workLines(admissibleNow, owedNow, slotWait);
  rememberWorkLines(projectId, work.digest, lines);
  const added = before === null ? null : addedSince(before, lines).size;
  const waits = [
    ...releaseActs.map((r) => ({ on: r.version, act: r.act })),
    ...standingDue.map((a) => ({ on: a.subject.key, act: a.act })),
  ];
  return { work, waits, added };
}
