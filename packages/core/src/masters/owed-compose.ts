import type { MasterMode } from '@forge/contracts/master-mode';
import type { MasterWork } from '@forge/contracts/master-verdict';
import { readAdmissibleIssues, readOwedComments } from '../devices/index.js';
import { type RunSlotsNow, runSlotsOf, slotsFull } from './admissible-line.js';
import { withHandover } from './carried.js';
import { lastFinishedPassStart } from './last-pass.js';
import { type Admissible, masterWork, type Owed } from './owed.js';
import { actionableOwed } from './owed-actionable.js';
import { holdOffOf, lineOf } from './owed-held.js';
import { idleOwed } from './owed-idle.js';
import { readLiveChecks } from './owed-live-checks.js';
import { releasesTheMasterNames } from './owed-release-gate.js';
import { readRoomIncidents } from './owed-room-incidents.js';
import { standingActsDue } from './owed-standings.js';
import { triagesTheMasterTakes } from './owed-triages.js';
import { mastersPorts } from './ports.js';
import type { OwedWait } from './verdict.js';
import { addedSince, workLines } from './work-lines.js';
import { workLinesAt } from './work-lines-seen.js';

/** The work, beside every act of it a release or an item waits on the master for (ISS-1278). */
export type MasterRead = {
  work: MasterWork;
  waits: OwedWait[];
  /** How many lines of work are new since the nudge the box echoed; null where that nudge's work is not known (ISS-1632). */
  added: number | null;
  /** The lines the digest was composed over: what `work-lines-seen.ts:rememberWorkLines` keeps, which only a verdict records. */
  lines: readonly string[];
  listed: ReadonlySet<string>;
};

/**
 * Everything a project's master on `deviceId` is owed this sweep: the issues it could open a wave
 * over, and the channel, threads, requirements, feedback (a triage, or an agent reporter's confirm), returned
 * designs, release notes, the release holds whose act is its own, the reviews an independent
 * judge owes that owe it a turn, and the live verdicts its latest shipped release owes.
 * A read that fails fails the verdict, which the box says and acts on nothing: none is skipped.
 * It composes and writes nothing; the verdict records the digest it composed (`service.ts:judgeMaster`).
 */
export async function readMasterWork(
  deviceId: string,
  projectId: string,
  lastDigest: string | null = null,
  /** A nudge that began no pass, or a master held by its account's limit, was never told the work: it gets the whole of it, never a delta. */
  whole = false,
  signal?: AbortSignal,
): Promise<MasterRead> {
  return workOf(await composeOwed(deviceId, projectId, signal), projectId, lastDigest, whole);
}

/** What every owed read of a project composes before it is shown against a digest: the slow half, which the verdict keeps (`owed-cache.ts`). */
export type OwedComposed = {
  admissibleNow: Admissible[];
  owedNow: Owed;
  mode: MasterMode;
  slots: RunSlotsNow;
  waits: OwedWait[];
};

/** The reads of everything a master is owed: no digest, no delta, nothing recorded. */
export async function composeOwed(
  deviceId: string,
  projectId: string,
  signal?: AbortSignal,
): Promise<OwedComposed> {
  const ports = mastersPorts();
  // read first: the admissible read applies its holds before its limit (ISS-1890)
  const standingsRead = ports.masterStandingsOwed(projectId);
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
    standingsRead.then((s) => readAdmissibleIssues({ deviceId, projectId, holdOff: holdOffOf(s) })),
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
    standingsRead,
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
  const { admissibleNow } = await lineOf(projectId, admissible.items, admissible.held, standings);
  const owedNow: Owed = actionableOwed({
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
    roomAsks: (await ports.roomAsksOwed?.(projectId, signal)) ?? [],
    idle: await idleOwed(projectId, admissibleNow),
    roomIncidents: await readRoomIncidents(projectId),
    staleWork: (await ports.staleWorkOwed?.(projectId)) ?? [],
    unaskedWaits: (await ports.unaskedWaitsOwed?.(projectId)) ?? [],
    personQuestions: (await ports.personQuestionsOwed?.(projectId)) ?? [],
    parkAnswers: (await ports.parkAnswersOwed?.(projectId)) ?? [],
    ruleFindings: (await ports.ruleFindingsOwed?.(projectId)) ?? [],
    reviews,
    ...liveChecks,
    releaseHolds,
    endedRunHolds,
    contentLanguage,
  });
  const waits = [
    ...releaseActs.map((r) => ({ on: r.version, act: r.act })),
    ...standingDue.map((a) => ({ on: a.subject.key, act: a.act })),
  ];
  return { admissibleNow, owedNow, mode, slots, waits };
}

/** The composed reads shown against the digest the box echoed: the cheap half. */
export async function workOf(
  c: OwedComposed,
  projectId: string,
  lastDigest: string | null,
  whole: boolean,
): Promise<MasterRead> {
  const { admissibleNow, owedNow, mode, slots, waits } = c;
  const before = lastDigest === null || whole ? null : await workLinesAt(projectId, lastDigest);
  const built = masterWork(admissibleNow, owedNow, mode, slots, before);
  const work = await withHandover(built, projectId, before);
  const slotWait = mode === 'direct' && admissibleNow.some((a) => !a.hold) && slotsFull(slots);
  const lines = workLines(admissibleNow, owedNow, slotWait);
  const added = before === null ? null : addedSince(before, lines).size;
  return {
    work,
    waits,
    added,
    lines,
    listed: new Set(admissibleNow.map((a) => a.issueId)),
  };
}
