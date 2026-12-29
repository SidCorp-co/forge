import type { MasterMode } from '@forge/contracts/master-mode';
import type { MasterWork } from '@forge/contracts/master-verdict';
import { withQueryLeg } from '../db/query-timing.js';
import { readAdmissibleIssues, readOwedComments } from '../devices/index.js';
import { type RunSlotsNow, runSlotsOf, slotsFull } from './admissible-line.js';
import { withHandover } from './carried.js';
import { heldQuiet, releaseHoldsLapsed, watchedStandings } from './hold-watch.js';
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
import { readUnprovenRooms } from './owed-unproven-rooms.js';
import type { PassesQuiet } from './pass-read.js';
import { type IssueHold, mastersPorts, type ReleaseHoldOwed } from './ports.js';
import type { OwedWait } from './verdict.js';
import { addedSince, issueLine, workLines } from './work-lines.js';
import { workLinesAt } from './work-lines-seen.js';

export type MasterRead = {
  work: MasterWork;
  waits: OwedWait[];
  added: number | null;
  lines: readonly string[];
  listed: ReadonlySet<string>;
  waiting: number;
  /** The lines of rows a hold keeps quiet: never new work to wake a master for. */
  quietLines?: ReadonlySet<string>;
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

async function together<T extends Record<string, Promise<unknown>>>(
  parts: T,
): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
  const keys = Object.keys(parts);
  const values = await Promise.all(Object.values(parts));
  return Object.fromEntries(keys.map((k, i) => [k, values[i]])) as {
    [K in keyof T]: Awaited<T[K]>;
  };
}

/** The release acts owed, and those a hold kept off the line until the event its condition names happened (FB-1661). */
async function releaseActsRead(ports: ReturnType<typeof mastersPorts>, projectId: string) {
  const [owed, lapsed] = await Promise.all([
    ports.releaseActsOwed(projectId),
    releaseHoldsLapsed(ports, projectId),
  ]);
  return [...owed, ...lapsed];
}

/** What the rooms this master voices say on every pass and never count: incidents, and rooms bound unproven (ISS-2373). */
async function roomsSaid(projectId: string) {
  const [roomIncidents, unprovenRooms] = await Promise.all([
    readRoomIncidents(projectId),
    readUnprovenRooms(projectId),
  ]);
  return { roomIncidents, unprovenRooms };
}

export async function composeOwed(
  deviceId: string,
  projectId: string,
  signal?: AbortSignal,
): Promise<OwedComposed> {
  const ports = mastersPorts();
  void part('release-rosters', async () => ports.offerReleaseRosters?.(projectId));
  const standingsRead = part('standings', () => watchedStandings(ports, projectId));
  const contentLanguageRead = part('content-language', () => ports.contentLanguageOf(projectId));
  const carriersRead = part('carriers', () => ports.draftCarriersWaiting(projectId));
  const admittedOnlyRead = part(
    'master-gate',
    async () => (await ports.masterGate(projectId)).mode === 'enforce',
  );
  const p = await together({
    admissible: part('admissible', () =>
      readAdmissibleIssues({ deviceId, projectId, holdOff: standingsRead.then(holdOffOf) }),
    ),
    comments: part('comments', () => readOwedComments(projectId)),
    channel: part('channel', () => ports.channelOwed(projectId)),
    breakdowns: part('breakdowns', () => ports.breakdownsOwed(projectId)),
    revisions: part('revisions', () => ports.revisionsOwed(projectId)),
    triages: part('triages', () => triagesTheMasterTakes(projectId)),
    confirms: part('confirms', () => ports.confirmsOwed(projectId)),
    designs: part('designs', () => ports.designsOwed(projectId)),
    designApprovals: part('design-approvals', () => ports.designApprovalsOwed(projectId)),
    releaseNotes: part('release-notes', () => ports.releaseNotesOwed(projectId)),
    unnamedReleases: part('unnamed-releases', () => releasesTheMasterNames(projectId)),
    contentLanguage: contentLanguageRead,
    stewardAsks: part('steward-asks', () => ports.stewardAsks(projectId)),
    questions: part('questions', () => ports.questionsOwed(projectId)),
    releaseMerges: part('release-merges', () => ports.releaseMergesOwed(projectId)),
    releaseApprovals: part('release-approvals', () => ports.releaseApprovalsOwed(projectId)),
    landedWork: part('landed-work', () => ports.landedWorkOwed(projectId)),
    wedgedWork: part('wedged-work', () => ports.wedgedWorkOwed(projectId)),
    merges: part('merges', () => ports.mergesOwed(projectId)),
    releaseActs: part('release-acts', () => releaseActsRead(ports, projectId)),
    standings: standingsRead,
    slots: part('run-slots', () => runSlotsOf(deviceId, projectId)),
    held: part('held', () => ports.breakdownsHeldBySteward(projectId)),
    carriers: carriersRead,
    intakeFailures: part('intake-failures', () => ports.intakeFailuresOwed(projectId)),
    unhandledRoomMessages: part(
      'unhandled-room',
      async () => (await ports.unhandledRoomMessagesOwed?.(projectId)) ?? [],
    ),
    reviews: part('reviews', () => ports.reviewsOwed(projectId)),
    liveChecks: part('live-checks', () => readLiveChecks(projectId)),
    releaseHolds: part('release-holds', () => ports.releaseHoldsOwed(projectId)),
    endedRunHolds: part('ended-run-holds', () => ports.endedRunHolds(projectId)),
    admittedOnly: admittedOnlyRead,
    requests: part('requests', async () => {
      if (await admittedOnlyRead) return [];
      const [waiting, carriers] = await Promise.all([
        ports.requestsWaiting(projectId),
        carriersRead,
      ]);
      const carried = new Set(carriers.map((c) => c.key));
      return waiting.filter((r) => r.kind !== 'issue' || !carried.has(r.key));
    }),
    warnedNotes: part('warned-notes', async () =>
      ports.releaseNotesWarned(projectId, await contentLanguageRead),
    ),
    answers: part('answers', async () => {
      const lastPass = await part('last-pass', () => lastFinishedPassStart(projectId));
      return lastPass ? ports.answersSince(projectId, lastPass) : [];
    }),
    mode: part('mode', () => ports.masterMode(projectId)),
    cases: part('cases', async () => (await ports.casesOwed?.(projectId)) ?? []),
    roomAsks: part('room-asks', async () => (await ports.roomAsksOwed?.(projectId, signal)) ?? []),
    requestSlips: part(
      'request-slips',
      async () => (await ports.requestSlipsOwed?.(projectId)) ?? [],
    ),
    ownerWaits: part('owner-waits', async () => (await ports.ownerWaitsOwed?.(projectId)) ?? []),
    productDebt: part('product-debt', async () => (await ports.productDebtOwed?.(projectId)) ?? []),
    roomsSaid: part('rooms-said', () => roomsSaid(projectId)),
    staleWork: part('stale-work', async () => (await ports.staleWorkOwed?.(projectId)) ?? []),
    unaskedWaits: part(
      'unasked-waits',
      async () => (await ports.unaskedWaitsOwed?.(projectId)) ?? [],
    ),
    personQuestions: part(
      'person-questions',
      async () => (await ports.personQuestionsOwed?.(projectId)) ?? [],
    ),
    parkAnswers: part('park-answers', async () => (await ports.parkAnswersOwed?.(projectId)) ?? []),
    ruleFindings: part(
      'rule-findings',
      async () => (await ports.ruleFindingsOwed?.(projectId)) ?? [],
    ),
    stoppedDeploys: part(
      'stopped-deploys',
      async () => (await ports.stoppedDeploysOwed?.(projectId)) ?? [],
    ),
  });
  const held = new Set(p.held);
  const breakdownsDue = p.breakdowns.filter((b) => !held.has(b.key));
  const { requests, carriers, triages, confirms, revisions, intakeFailures, designs } = p;
  const naming = { requests, carriers, triages, confirms, revisions, intakeFailures, designs };
  const standingDue = standingActsDue(p.standings.acts, p.admittedOnly, {
    ...naming,
    ...{ designApprovals: p.designApprovals, breakdownsDue, releaseNotes: p.releaseNotes },
    ...{ warnedNotes: p.warnedNotes, marks: p.merges.marks, landedWork: p.landedWork },
    ...{ wedgedWork: p.wedgedWork, releaseHolds: p.releaseHolds, reviews: p.reviews },
  });
  const { admissibleNow } = await part('line', () =>
    lineOf(projectId, p.admissible.items, p.admissible.held, p.standings),
  );
  const owedNow: Owed = actionableOwed({
    designs,
    designApprovals: p.designApprovals,
    revisions,
    breakdowns: breakdownsDue,
    triages,
    confirms,
    comments: p.comments.items,
    documents: p.channel.documents,
    builderRuns: p.channel.builderRuns,
    releaseNotes: p.releaseNotes,
    warnedNotes: p.warnedNotes,
    unnamedReleases: p.unnamedReleases,
    releaseMerges: p.releaseMerges,
    releaseApprovals: p.releaseApprovals,
    releaseActs: p.releaseActs,
    standingActs: standingDue,
    answers: p.answers,
    stewardAsks: p.stewardAsks,
    questions: p.questions,
    landedWork: p.landedWork,
    wedgedWork: p.wedgedWork,
    marks: p.merges.marks,
    filings: p.merges.filings,
    recordings: p.merges.recordings,
    requests,
    carriers,
    intakeFailures,
    unhandledRoomMessages: p.unhandledRoomMessages,
    cases: p.cases,
    roomAsks: p.roomAsks,
    requestSlips: p.requestSlips,
    ownerWaitsToRaise: p.ownerWaits.filter((o) => !o.raisedAt),
    ownerWaitsHeld: p.ownerWaits.filter((o) => o.raisedAt),
    idle: await part('idle', () => idleOwed(projectId, admissibleNow)),
    ...p.roomsSaid,
    staleWork: p.staleWork,
    unaskedWaits: p.unaskedWaits,
    personQuestions: p.personQuestions,
    parkAnswers: p.parkAnswers,
    ruleFindings: p.ruleFindings,
    productDebt: p.productDebt,
    stoppedDeploys: p.stoppedDeploys,
    reviews: p.reviews,
    ...p.liveChecks,
    ...heldApart(p.releaseHolds, p.standings),
    endedRunHolds: p.endedRunHolds,
    contentLanguage: p.contentLanguage,
  });
  const waits = waitsOf(p.releaseActs, standingDue, p.channel.builderRuns);
  return { admissibleNow, owedNow, mode: p.mode, slots: p.slots, waits };
}

/** FB-1484: a release-gate row the master's own decision holds is said as held, not owed, until that decision lapses. */
export function heldApart(
  holds: readonly ReleaseHoldOwed[],
  standings: { heldIssues: ReadonlySet<string>; holds: ReadonlyMap<string, IssueHold> },
): { releaseHolds: ReleaseHoldOwed[]; releaseHoldsHeld: ReleaseHoldOwed[] } {
  const held = holds.flatMap((h) => {
    const hold = standings.heldIssues.has(h.issueId) ? standings.holds.get(h.issueId) : undefined;
    return hold ? [{ ...h, hold }] : [];
  });
  const ids = new Set(held.map((h) => h.issueId));
  return { releaseHolds: holds.filter((h) => !ids.has(h.issueId)), releaseHoldsHeld: held };
}

export const BUILDER_RUN_ACT = 'work the ecosystem builder run, which names no issue';

/** Every owed act a stall counts that names no issue is named here, so owed and waits agree (ISS-2094 c8). */
export function waitsOf(
  releaseActs: readonly { version: string; act: string }[],
  standingDue: readonly { subject: { key: string }; act: string }[],
  builderRuns: readonly { id: string }[],
): OwedWait[] {
  return [
    ...releaseActs.map((r) => ({ on: r.version, act: r.act })),
    ...standingDue.map((a) => ({ on: a.subject.key, act: a.act })),
    ...builderRuns.map((r) => ({ on: r.id, act: BUILDER_RUN_ACT })),
  ];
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
  const waitingLines = new Set(admissibleNow.filter(heldQuiet).map(issueLine));
  const added =
    before === null
      ? null
      : [...addedSince(before, lines)].filter((l) => !waitingLines.has(l)).length;
  return {
    work,
    waits,
    added,
    lines,
    listed: new Set(admissibleNow.map((a) => a.issueId)),
    waiting: waitingLines.size,
    quietLines: waitingLines,
  };
}

export function judgedWorkOf(read: MasterRead, quiet?: PassesQuiet) {
  const { work, waits, added, waiting } = read;
  return {
    ...work,
    admissible: work.admissible - waiting,
    waiting,
    waits,
    added,
    ...(quiet ? { quiet } : {}),
  };
}
