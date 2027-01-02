import { createHash } from 'node:crypto';
import { contentLanguageName } from '@forge/contracts/content-language';
import type { MasterMode } from '@forge/contracts/master-mode';
import type { MasterPassModel, MasterWork } from '@forge/contracts/master-verdict';
import {
  RELEASE_NAME_WORDS_MAX,
  RELEASE_NOTE_TITLE_WORDS_MAX,
} from '@forge/contracts/release-notes';
import type { ReleaseEndedRunHold } from '@forge/contracts/releases';
import type { readAdmissibleIssues } from '../devices/index.js';
import { type GuideSlug, guideCall } from '../guides/index.js';
import { agrees } from '../lib/plural.js';
import { admissibleLine, type RunSlotsNow, slotsFull } from './admissible-line.js';
import { contentLanguageLine } from './content-language-line.js';
import { type AnswerOwed, answersLine } from './owed-answers.js';
import { casesLine, casesUntoldLine } from './owed-cases.js';
import { type CleanupLeftOwed, cleanupLeftLine } from './owed-cleanup-left.js';
import { confirmsLine } from './owed-confirms.js';
import { approvalsLine, returnedLine } from './owed-designs.js';
import {
  carriersLine,
  intakeFailuresLine,
  requestsLine,
  unhandledRoomLine,
} from './owed-drafts.js';
import { idleLine } from './owed-idle.js';
import { liveChecksLine } from './owed-live-checks.js';
import { landedWorkLine, mergesLine } from './owed-merges.js';
import { ownerWaitsHeldLine, ownerWaitsToRaiseLine } from './owed-owner-waits.js';
import { parkAnswersLine } from './owed-parks.js';
import { productDebtLine } from './owed-product-debt.js';
import { recordingsLine, releaseHoldsLine, releasesLine } from './owed-release-gate.js';
import { releaseRunsEndedLine } from './owed-release-runs-ended.js';
import { requestSlipsLine } from './owed-request-slips.js';
import { reviewsLine } from './owed-reviews.js';
import { roomAsksLine } from './owed-room-asks.js';
import { type RoomIncidentOwed, roomIncidentsLine } from './owed-room-incidents.js';
import { slotShortfallLine, slotShortfallWork } from './owed-slot-shortfall.js';
import { personQuestionsLine, staleWorkLine, unaskedWaitLine } from './owed-stale.js';
import { standingActsLine } from './owed-standings.js';
import { stewardAsksLine } from './owed-steward-asks.js';
import { stoppedDeploysLine } from './owed-stopped-deploys.js';
import { type TriageOwed, triagesLine } from './owed-triages.js';
import { type UnprovenRoomOwed, unprovenRoomsLine } from './owed-unproven-rooms.js';
import { landedWorkHeldLine, wedgedWorkLine } from './owed-wedge.js';
import { DIRECT_NUDGE, DIRECT_ORDER, NUDGE } from './pass-order.js';
import type {
  AgentConfirmOwed,
  CaseOwed,
  CaseUntold,
  DesignApprovalOwed,
  FilingOwed,
  FilingRecordOwed,
  IdleOwed,
  IssueHold,
  LiveCheckOwed,
  LiveCheckWaiting,
  MarkOwed,
  OwnerWaitOwed,
  ParkAnswerOwed,
  PersonQuestionOwed,
  ProductDebtOwed,
  ReleaseActOwed,
  ReleaseHoldOwed,
  ReleaseMergeOwed,
  ReleaseRunEndedOwed,
  RequestSlipOwed,
  ReviewOwed,
  RoomAskOwed,
  RuleFindingOwed,
  SlotShortfallOwed,
  StaleWorkOwed,
  StandingActOwed,
  StewardAsk,
  StoppedDeployOwed,
  UnaskedWaitOwed,
  UnhandledRoomMessages,
  WaitingRequest,
} from './ports.js';
import {
  addedSince,
  issueLine,
  onlyAdded,
  SAID_NOT_COUNTED,
  SLOT_FREED,
  SLOT_WAIT_LINE,
  workLines,
} from './work-lines.js';

export type Admissible = Awaited<ReturnType<typeof readAdmissibleIssues>>['items'][number] & {
  /** The last pass ended with this critical or high issue admissible, dispatched nothing and recorded no decision on it (ISS-1706). */
  passedOver?: true;
  /** A decision of the master holds it: it stays on the line with the hold as data (ISS-1893). */
  hold?: IssueHold;
};

/** Everything a project's master is owed besides its admissible issues, as one read. */
export interface Owed {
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
  releaseApprovals: { runId: string; version: string | null; namesNoEnvironment?: boolean }[];
  /** Every act a release's standing names the master for, read from the release page (ISS-1058, ISS-1278). */
  releaseActs: ReleaseActOwed[];
  /** Every act an open issue's, requirement's, feedback item's or workflow's standing names the master for (ISS-1278). */
  standingActs: StandingActOwed[];
  /** Park questions answered since the master's last finished pass began, with what each did. */
  answers: AnswerOwed[];
  /** What the steward asked the master to act on, each standing until its item's standing moves. */
  stewardAsks: StewardAsk[];
  /** Open questions owed to the master or a peer agent, oldest first (REQ-79 BC-14). */
  questions: { id: string; on: string | null; waitsOn?: string | null }[];
  /** `in_progress` issues the wedge pass left because their work landed, owed their move to `awaiting_release` (ISS-564). */
  landedWork: {
    issueId: string;
    key: string;
    commit: string | null;
    mergedAt: string;
    status: 'in_progress' | 'open';
  }[];
  landedWorkHeld?: { issueId: string; key: string; recordBy: string }[];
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
  casesUntold?: CaseUntold[];
  roomAsks?: RoomAskOwed[];
  /** Voiced requests that broke "a reaction within 10 minutes, then one result" (ISS-2288 c9): said, never counted. */
  requestSlips?: RequestSlipOwed[];
  /** Waits on the owner open a day after his technical thread was told, not yet raised there again (ISS-1603 c6). */
  ownerWaitsToRaise?: OwnerWaitOwed[];
  /** The same waits once raised: held on him, said on every pass, never counted. */
  ownerWaitsHeld?: OwnerWaitOwed[];
  idle?: IdleOwed[];
  slotShortfall?: SlotShortfallOwed[];
  /** Incidents of the rooms this master voices: said, never counted (REQ-138). */
  roomIncidents?: RoomIncidentOwed[];
  unprovenRooms?: UnprovenRoomOwed[];
  /** Unblocked issues silent past 12 hours (REQ-130 BC-2). */
  staleWork?: StaleWorkOwed[];
  unaskedWaits?: UnaskedWaitOwed[];
  personQuestions?: PersonQuestionOwed[];
  /** Parks whose question has a comment since they began (REQ-130 BC-3). */
  parkAnswers?: ParkAnswerOwed[];
  ruleFindings?: RuleFindingOwed[];
  productDebt?: ProductDebtOwed[];
  stoppedDeploys?: StoppedDeployOwed[];
  releaseRunsEnded?: ReleaseRunEndedOwed[];
  /** The last cleanup run ended without its report: what it left, until a report covers it (ISS-2284 c70). */
  cleanupLeft?: CleanupLeftOwed[];
  reviews: ReviewOwed[];
  /** Issues the latest shipped release closed, each owing its live verdict (ISS-1200). */
  liveChecks: LiveCheckOwed[];
  /** Live checks no judge can get in to take, each waiting on a person: said, never counted (FB-611). */
  liveChecksWaiting?: LiveCheckWaiting[];
  /** Release holds on waiting issues whose act is the master's, each named with its command (ISS-888). */
  releaseHolds: ReleaseHoldOwed[];
  releaseHoldsHeld?: ReleaseHoldOwed[];
  /** Ended release runs still claiming gate issues no roster carries, each with its act (ISS-961). */
  endedRunHolds: ReleaseEndedRunHold[];
  /** The project's content language tag, which a release note is written in. */
  contentLanguage: string;
}

/** A line names the guide that holds its method by slug, never restates it (REQ-23 BC-2). */
const method = (slug: GuideSlug) => `\`${guideCall(slug)}\``;

/** REQ-79 BC-14: a decision outside strict is the master's, and no person's Needs you lists it. */
function questionsLine(all: Owed['questions']): string {
  const questions = all.filter((q) => !q.waitsOn);
  return masterQuestionsLine(questions) + relayedQuestionsLine(all.filter((q) => q.waitsOn));
}

const onItem = (q: Owed['questions'][number]) => (q.on ? `${q.id} on ${q.on}` : q.id);

function relayedQuestionsLine(questions: Owed['questions']): string {
  if (questions.length === 0) return '';
  const named = questions.map((q) => `${onItem(q)} waits on ${q.waitsOn}`);
  return ` ${questions.length} question${agrees(questions.length, ' waits', 's wait')} on a person who is no member of the project, not on you (${named.join('; ')}): it is theirs to answer, never yours to decide. Put it to them where they read, then answer it with their words as \`text\` and say on the issue who said them and where, or keep it open with \`stillWaits\`. Where they are a member under another name, name them on the park (\`forge-runner api issues/<id>/transition -X POST\` at \`needs_info\` with \`askedOf\`, or \`waitsOn\` and \`who\`), which puts it in their Needs you.`;
}

function masterQuestionsLine(questions: Owed['questions']): string {
  if (questions.length === 0) return '';
  const named = questions.map(onItem);
  return ` ${questions.length} question${agrees(questions.length, ' is', 's are')} owed by you or a peer agent, not a person (${named.join('; ')}): read each (\`forge-runner api questions/<id>\`), then decide it and answer at \`forge-runner api questions/<id>/answer -X POST\` with the round it is on and one of its options or a text (\`{"round":<n>,"optionId":"<id>"}\`, or \`"text"\` where the round asks for text, or both where the option chosen \`takesText\`); \`note\` travels only on a channel gate's or a steward decision's question and is refused \`QUESTION_NOTE_NOT_TAKEN\` on any other, so record your reason there as a decision on the issue it stands on (\`forge-runner api issues/<id>/events -X POST\` with \`{"kind":"decision","contract":1,"fields":[{"key":"decision","value":"…"},{"key":"why","value":"…"}]}\`); or void it with its \`reason\` (\`forge-runner api questions/<id>/void -X POST\`); an answer returns a parked issue to the status it left unless it sends \`stillWaits\` \`{"reason","waitsOn"}\` beside it; ${method('pipeline-and-issue-lifecycle')} (Who answers, on its page \`guides/pipeline-and-issue-lifecycle-needs-info.md\`) is how.`;
}

/** The sentence a nudge or a first brief carries for what is owed besides issues; empty when nothing is. */
export function owedLine(owed: Owed): string {
  let line =
    idleLine(owed.idle) +
    slotShortfallLine(owed.slotShortfall) +
    casesLine(owed.cases) +
    casesUntoldLine(owed.casesUntold) +
    roomIncidentsLine(owed.roomIncidents) +
    unprovenRoomsLine(owed.unprovenRooms) +
    roomAsksLine(owed.roomAsks) +
    requestSlipsLine(owed.requestSlips) +
    ownerWaitsToRaiseLine(owed.ownerWaitsToRaise) +
    ownerWaitsHeldLine(owed.ownerWaitsHeld) +
    parkAnswersLine(owed.parkAnswers) +
    unaskedWaitLine(owed.unaskedWaits) +
    personQuestionsLine(owed.personQuestions) +
    staleWorkLine(owed.staleWork) +
    stoppedDeploysLine(owed.stoppedDeploys) +
    releaseRunsEndedLine(owed.releaseRunsEnded) +
    cleanupLeftLine(owed.cleanupLeft) +
    returnedLine(owed) +
    approvalsLine(owed.designApprovals) +
    answersLine(owed.answers) +
    stewardAsksLine(owed.stewardAsks) +
    questionsLine(owed.questions) +
    landedWorkLine(owed.landedWork) +
    landedWorkHeldLine(owed.landedWorkHeld) +
    wedgedWorkLine(owed.wedgedWork) +
    mergesLine(owed.marks, owed.filings) +
    recordingsLine(owed.recordings) +
    releaseHoldsLine(owed.releaseHolds, owed.endedRunHolds, owed.releaseHoldsHeld) +
    confirmsLine(owed.confirms) +
    requestsLine(owed.requests) +
    carriersLine(owed.carriers) +
    intakeFailuresLine(owed.intakeFailures) +
    unhandledRoomLine(owed.unhandledRoomMessages) +
    reviewsLine(owed.reviews) +
    liveChecksLine(owed.liveChecks, owed.liveChecksWaiting) +
    standingActsLine(owed.standingActs) +
    productDebtLine(owed.productDebt);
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
  return Object.entries(owed).reduce(
    (n, [key, items]) => (SAID_NOT_COUNTED.has(key) ? n : n + (items as unknown[]).length),
    0,
  );
}

/** The work's digest, equality only; `slotWait` moves it as the rows wait or a slot frees (ISS-1297). */
export function workDigest(admissible: Admissible[], owed: Owed, slotWait = false): string {
  const hash = createHash('sha256');
  for (const line of workLines(admissible, owed, slotWait)) hash.update(`${line}\n`);
  return hash.digest('hex').slice(0, 32);
}

/**
 * The tier a pass on this work runs on (REQ-122 BC-5): `small` where nothing is admissible and
 * everything owed is a read of state or a triage (a triage, a confirm, a comment, an answer, a
 * question, an unhandled room message), `large` for code, landing, release and every decision.
 */
export function passModel(admissible: Admissible[], owed: Owed): MasterPassModel {
  const total = count(owed);
  const reads =
    owed.triages.length +
    owed.confirms.length +
    owed.comments.length +
    owed.answers.length +
    owed.questions.length +
    (owed.unhandledRoomMessages ?? []).length;
  return admissible.length === 0 && total > 0 && total === reads ? 'small' : 'large';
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
  const only =
    admissible.length === 1 && owedCount === (owed.idle?.length ?? 0) ? admissible[0] : undefined;
  const direct = mode === 'direct';
  const slotWait = direct && admissible.some((a) => !a.hold) && slotsFull(slots);
  return {
    admissible: admissible.length,
    owed: owedCount,
    liveChecks: owed.liveChecks.length,
    model: passModel(admissible, owed),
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
  if (added.size === 0) return '';
  const newIssues = admissible.filter((a) => added.has(issueLine(a)));
  const short = (owed.slotShortfall ?? []).some((s) => added.has(slotShortfallWork(s)));
  const issues =
    newIssues.length > 0 || short || added.has(SLOT_WAIT_LINE) || added.has(SLOT_FREED)
      ? admissibleLine(direct || short ? admissible : newIssues, slots)
      : '';
  return `Pass. New since your last pass (the method you hold stands, ${method('dispatch')}):${issues}${owedLine({ ...onlyAdded(owed, added), roomIncidents: owed.roomIncidents ?? [], unprovenRooms: owed.unprovenRooms ?? [], ownerWaitsHeld: owed.ownerWaitsHeld ?? [] })}`;
}
