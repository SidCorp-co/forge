import type { MasterMode } from '@forge/contracts/master-mode';
import type { MasterWork } from '@forge/contracts/master-verdict';
import { withQueryLeg } from '../db/query-timing.js';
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

export type MasterRead = {
  work: MasterWork;
  waits: OwedWait[];
  added: number | null;
  lines: readonly string[];
  listed: ReadonlySet<string>;
};

export async function readMasterWork(
  deviceId: string,
  projectId: string,
  lastDigest: string | null = null,
  whole = false,
  signal?: AbortSignal,
): Promise<MasterRead> {
  return workOf(await composeOwed(deviceId, projectId, signal), projectId, lastDigest, whole);
}

export type OwedComposed = {
  admissibleNow: Admissible[];
  owedNow: Owed;
  mode: MasterMode;
  slots: RunSlotsNow;
  waits: OwedWait[];
};

/** One part of the composition, named on the request's `Server-Timing` with the statements it sends (ISS-2304). */
const part = <T>(name: string, read: () => Promise<T>): Promise<T> =>
  withQueryLeg(`owed-${name}`, read);

export async function composeOwed(
  deviceId: string,
  projectId: string,
  signal?: AbortSignal,
): Promise<OwedComposed> {
  const ports = mastersPorts();
  const standingsRead = part('standings', () => ports.masterStandingsOwed(projectId));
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
    part('admissible', async () =>
      readAdmissibleIssues({ deviceId, projectId, holdOff: holdOffOf(await standingsRead) }),
    ),
    part('comments', () => readOwedComments(projectId)),
    part('channel', () => ports.channelOwed(projectId)),
    part('breakdowns', () => ports.breakdownsOwed(projectId)),
    part('revisions', () => ports.revisionsOwed(projectId)),
    part('triages', () => triagesTheMasterTakes(projectId)),
    part('confirms', () => ports.confirmsOwed(projectId)),
    part('designs', () => ports.designsOwed(projectId)),
    part('design-approvals', () => ports.designApprovalsOwed(projectId)),
    part('release-notes', () => ports.releaseNotesOwed(projectId)),
    part('unnamed-releases', () => releasesTheMasterNames(projectId)),
    part('content-language', () => ports.contentLanguageOf(projectId)),
    part('steward-asks', () => ports.stewardAsks(projectId)),
    part('questions', () => ports.questionsOwed(projectId)),
    part('release-merges', () => ports.releaseMergesOwed(projectId)),
    part('release-approvals', () => ports.releaseApprovalsOwed(projectId)),
    part('landed-work', () => ports.landedWorkOwed(projectId)),
    part('wedged-work', () => ports.wedgedWorkOwed(projectId)),
    part('merges', () => ports.mergesOwed(projectId)),
    part('release-acts', () => ports.releaseActsOwed(projectId)),
    standingsRead,
    part('run-slots', () => runSlotsOf(deviceId, projectId)),
  ]);
  const held = new Set(await part('held', () => ports.breakdownsHeldBySteward(projectId)));
  const carriers = await part('carriers', () => ports.draftCarriersWaiting(projectId));
  const intakeFailures = await part('intake-failures', () => ports.intakeFailuresOwed(projectId));
  const unhandledRoomMessages =
    (await part('unhandled-room', async () => ports.unhandledRoomMessagesOwed?.(projectId))) ?? [];
  const reviews = await part('reviews', () => ports.reviewsOwed(projectId));
  const liveChecks = await part('live-checks', () => readLiveChecks(projectId));
  const releaseHolds = await part('release-holds', () => ports.releaseHoldsOwed(projectId));
  const endedRunHolds = await part('ended-run-holds', () => ports.endedRunHolds(projectId));
  const carried = new Set(carriers.map((c) => c.key));
  const admittedOnly =
    (await part('master-gate', () => ports.masterGate(projectId))).mode === 'enforce';
  const requests = (
    admittedOnly ? [] : await part('requests', () => ports.requestsWaiting(projectId))
  ).filter((r) => r.kind !== 'issue' || !carried.has(r.key));
  const breakdownsDue = breakdowns.filter((b) => !held.has(b.key));
  const warnedNotes = await part('warned-notes', () =>
    ports.releaseNotesWarned(projectId, contentLanguage),
  );
  const lastPass = await part('last-pass', () => lastFinishedPassStart(projectId));
  const answers = lastPass
    ? await part('answers', () => ports.answersSince(projectId, lastPass))
    : [];
  const mode = await part('mode', () => ports.masterMode(projectId));
  const naming = { requests, carriers, triages, confirms, revisions, intakeFailures, designs };
  const standingDue = standingActsDue(standings.acts, admittedOnly, {
    ...naming,
    ...{ designApprovals, breakdownsDue, releaseNotes, warnedNotes, marks: merges.marks },
    ...{ landedWork, wedgedWork, releaseHolds, reviews },
  });
  const { admissibleNow } = await part('line', () =>
    lineOf(projectId, admissible.items, admissible.held, standings),
  );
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
    cases: (await part('cases', async () => ports.casesOwed?.(projectId))) ?? [],
    roomAsks: (await part('room-asks', async () => ports.roomAsksOwed?.(projectId, signal))) ?? [],
    idle: await part('idle', () => idleOwed(projectId, admissibleNow)),
    roomIncidents: await part('room-incidents', () => readRoomIncidents(projectId)),
    staleWork: (await part('stale-work', async () => ports.staleWorkOwed?.(projectId))) ?? [],
    unaskedWaits:
      (await part('unasked-waits', async () => ports.unaskedWaitsOwed?.(projectId))) ?? [],
    personQuestions:
      (await part('person-questions', async () => ports.personQuestionsOwed?.(projectId))) ?? [],
    parkAnswers: (await part('park-answers', async () => ports.parkAnswersOwed?.(projectId))) ?? [],
    ruleFindings:
      (await part('rule-findings', async () => ports.ruleFindingsOwed?.(projectId))) ?? [],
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
