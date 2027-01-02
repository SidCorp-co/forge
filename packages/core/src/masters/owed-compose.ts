import type { MasterMode } from '@forge/contracts/master-mode';
import type { MasterWork } from '@forge/contracts/master-verdict';
import { withQueryLeg } from '../db/query-timing.js';
import { withReadMemo } from '../db/read-memo.js';
import { readAdmissibleIssues, readOwedComments } from '../devices/index.js';
import { type RunSlotsNow, runSlotsOf, slotsFull } from './admissible-line.js';
import { withHandover } from './carried.js';
import { heldQuiet, releaseHoldsLapsed, watchedStandings } from './hold-watch.js';
import { lastFinishedPassStart } from './last-pass.js';
import { type Admissible, masterWork, type Owed } from './owed.js';
import { actionableOwed } from './owed-actionable.js';
import { readCleanupLeft } from './owed-cleanup-left.js';
import { holdOffOf, lineOf, withHolds } from './owed-held.js';
import { idleOwed, takeableRows } from './owed-idle.js';
import { readLiveChecks } from './owed-live-checks.js';
import { releasesTheMasterNames } from './owed-release-gate.js';
import { slipsStillOwed } from './owed-request-slips.js';
import { readRoomIncidents } from './owed-room-incidents.js';
import { standingActsDue } from './owed-standings.js';
import { triagesTheMasterTakes } from './owed-triages.js';
import { readUnprovenRooms } from './owed-unproven-rooms.js';
import type { PassesQuiet } from './pass-read.js';
import {
  type IssueHold,
  mastersPorts,
  type OwnerWaitsKeep,
  type ReleaseHoldOwed,
} from './ports.js';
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
const DAY_MS = 24 * 60 * 60_000;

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

async function shortfallRead(
  ports: ReturnType<typeof mastersPorts>,
  ids: { deviceId: string; projectId: string },
  admissible: Promise<{ items: Admissible[]; held: Admissible[] }>,
  standings: Promise<Parameters<typeof withHolds>[2]>,
) {
  const { items, held } = await admissible;
  const queued = takeableRows(withHolds(items, held, await standings)).length;
  return (await ports.slotShortfallOwed?.(ids.deviceId, ids.projectId, queued)) ?? [];
}

async function roomsSaid(projectId: string) {
  const [roomIncidents, unprovenRooms] = await Promise.all([
    readRoomIncidents(projectId),
    readUnprovenRooms(projectId),
  ]);
  return { roomIncidents, unprovenRooms };
}

/** The parts that read room rows (`support_actions`): after a room write only these are read again over a kept composition (ISS-2304 r21); `roomsSaid` is what the rooms say on every pass and never count, incidents and rooms bound unproven (ISS-2373). */
export const ROOM_PARTS: ReadonlySet<string> = new Set([
  'unhandledRoomMessages',
  'casesUntold',
  'roomAsks',
  'requestSlips',
  'ownerWaits',
  'roomsSaid',
]);

export interface OwedReuse {
  parts: OwedParts;
  reread: ReadonlySet<string>;
}

export type OwedParts = Awaited<ReturnType<typeof readParts>>;

const partsOf = new WeakMap<OwedComposed, OwedParts>();

export const owedPartsOf = (composed: OwedComposed): OwedParts | undefined => partsOf.get(composed);

function readParts(deviceId: string, projectId: string, signal?: AbortSignal, reuse?: OwedReuse) {
  const ports = mastersPorts();
  const was = reuse?.parts as Record<string, unknown> | undefined;
  const take = <T>(key: string, name: string, read: () => Promise<T>): Promise<T> =>
    was && !reuse?.reread.has(key) ? Promise.resolve(was[key] as T) : part(name, read);
  const ownerWaitsKeep: OwnerWaitsKeep = reuse?.parts.ownerWaitsKeep ?? {};
  if (!reuse) void part('release-rosters', async () => ports.offerReleaseRosters?.(projectId));
  const standingsRead = take('standings', 'standings', () => watchedStandings(ports, projectId));
  const contentLanguageRead = take('contentLanguage', 'content-language', () =>
    ports.contentLanguageOf(projectId),
  );
  const carriersRead = take('carriers', 'carriers', () => ports.draftCarriersWaiting(projectId));
  const admittedOnlyRead = take(
    'admittedOnly',
    'master-gate',
    async () => (await ports.masterGate(projectId)).mode === 'enforce',
  );
  const admissibleRead = take('admissible', 'admissible', () =>
    readAdmissibleIssues({ deviceId, projectId, holdOff: standingsRead.then(holdOffOf) }),
  );
  return together({
    admissible: admissibleRead,
    comments: take('comments', 'comments', () => readOwedComments(projectId)),
    channel: take('channel', 'channel', () => ports.channelOwed(projectId)),
    breakdowns: take('breakdowns', 'breakdowns', () => ports.breakdownsOwed(projectId)),
    revisions: take('revisions', 'revisions', () => ports.revisionsOwed(projectId)),
    triages: take('triages', 'triages', () => triagesTheMasterTakes(projectId)),
    confirms: take('confirms', 'confirms', () => ports.confirmsOwed(projectId)),
    designs: take('designs', 'designs', () => ports.designsOwed(projectId)),
    designApprovals: take('designApprovals', 'design-approvals', () =>
      ports.designApprovalsOwed(projectId),
    ),
    releaseNotes: take('releaseNotes', 'release-notes', () => ports.releaseNotesOwed(projectId)),
    unnamedReleases: take('unnamedReleases', 'unnamed-releases', () =>
      releasesTheMasterNames(projectId),
    ),
    contentLanguage: contentLanguageRead,
    stewardAsks: take('stewardAsks', 'steward-asks', () => ports.stewardAsks(projectId)),
    questions: take('questions', 'questions', () => ports.questionsOwed(projectId)),
    releaseMerges: take('releaseMerges', 'release-merges', () =>
      ports.releaseMergesOwed(projectId),
    ),
    releaseApprovals: take('releaseApprovals', 'release-approvals', () =>
      ports.releaseApprovalsOwed(projectId),
    ),
    landedWork: take('landedWork', 'landed-work', () => ports.landedWorkOwed(projectId)),
    wedgedWork: take('wedgedWork', 'wedged-work', () => ports.wedgedWorkOwed(projectId)),
    merges: take('merges', 'merges', () => ports.mergesOwed(projectId)),
    releaseActs: take('releaseActs', 'release-acts', () => releaseActsRead(ports, projectId)),
    standings: standingsRead,
    slots: take('slots', 'run-slots', () => runSlotsOf(deviceId, projectId)),
    slotShortfall: take('slotShortfall', 'slot-shortfall', () =>
      shortfallRead(ports, { deviceId, projectId }, admissibleRead, standingsRead),
    ),
    held: take('held', 'held', () => ports.breakdownsHeldBySteward(projectId)),
    carriers: carriersRead,
    intakeFailures: take('intakeFailures', 'intake-failures', () =>
      ports.intakeFailuresOwed(projectId),
    ),
    unhandledRoomMessages: take(
      'unhandledRoomMessages',
      'unhandled-room',
      async () => (await ports.unhandledRoomMessagesOwed?.(projectId)) ?? [],
    ),
    reviews: take('reviews', 'reviews', () => ports.reviewsOwed(projectId)),
    liveChecks: take('liveChecks', 'live-checks', () => readLiveChecks(projectId)),
    releaseHolds: take('releaseHolds', 'release-holds', () => ports.releaseHoldsOwed(projectId)),
    endedRunHolds: take('endedRunHolds', 'ended-run-holds', () => ports.endedRunHolds(projectId)),
    admittedOnly: admittedOnlyRead,
    requests: take('requests', 'requests', async () => {
      if (await admittedOnlyRead) return [];
      const [waiting, carriers] = await Promise.all([
        ports.requestsWaiting(projectId),
        carriersRead,
      ]);
      const carried = new Set(carriers.map((c) => c.key));
      return waiting.filter((r) => r.kind !== 'issue' || !carried.has(r.key));
    }),
    warnedNotes: take('warnedNotes', 'warned-notes', async () =>
      ports.releaseNotesWarned(projectId, await contentLanguageRead),
    ),
    answers: take('answers', 'answers', async () => {
      const lastPass = await part('last-pass', () => lastFinishedPassStart(projectId));
      return lastPass ? ports.answersSince(projectId, lastPass) : [];
    }),
    mode: take('mode', 'mode', () => ports.masterMode(projectId)),
    cases: take('cases', 'cases', async () => (await ports.casesOwed?.(projectId)) ?? []),
    casesUntold: take(
      'casesUntold',
      'cases-untold',
      async () => (await ports.casesUntoldOwed?.(projectId)) ?? [],
    ),
    roomAsks: take(
      'roomAsks',
      'room-asks',
      async () => (await ports.roomAsksOwed?.(projectId, signal)) ?? [],
    ),
    requestSlips: take(
      'requestSlips',
      'request-slips',
      async () => (await ports.requestSlipsOwed?.(projectId)) ?? [],
    ),
    ownerWaitsKeep: Promise.resolve(ownerWaitsKeep),
    ownerWaits: take(
      'ownerWaits',
      'owner-waits',
      async () => (await ports.ownerWaitsOwed?.(projectId, ownerWaitsKeep)) ?? [],
    ),
    productDebt: take(
      'productDebt',
      'product-debt',
      async () => (await ports.productDebtOwed?.(projectId)) ?? [],
    ),
    roomsSaid: take('roomsSaid', 'rooms-said', () => roomsSaid(projectId)),
    staleWork: take(
      'staleWork',
      'stale-work',
      async () => (await ports.staleWorkOwed?.(projectId)) ?? [],
    ),
    unaskedWaits: take(
      'unaskedWaits',
      'unasked-waits',
      async () => (await ports.unaskedWaitsOwed?.(projectId)) ?? [],
    ),
    personQuestions: take(
      'personQuestions',
      'person-questions',
      async () => (await ports.personQuestionsOwed?.(projectId)) ?? [],
    ),
    parkAnswers: take(
      'parkAnswers',
      'park-answers',
      async () => (await ports.parkAnswersOwed?.(projectId)) ?? [],
    ),
    ruleFindings: take(
      'ruleFindings',
      'rule-findings',
      async () => (await ports.ruleFindingsOwed?.(projectId)) ?? [],
    ),
    stoppedDeploys: take(
      'stoppedDeploys',
      'stopped-deploys',
      async () => (await ports.stoppedDeploysOwed?.(projectId)) ?? [],
    ),
    cleanupLeft: take('cleanupLeft', 'cleanup-left', () => readCleanupLeft(projectId)),
    releaseRunsEnded: take('releaseRunsEnded', 'release-runs-ended', async () => {
      const since = (await lastFinishedPassStart(projectId)) ?? new Date(Date.now() - DAY_MS);
      return (await ports.releaseRunsEndedOwed?.(projectId, since)) ?? [];
    }),
  });
}

export async function composeOwed(
  deviceId: string,
  projectId: string,
  signal?: AbortSignal,
  reuse?: OwedReuse,
): Promise<OwedComposed> {
  const p = await readParts(deviceId, projectId, signal, reuse);
  const composed = await assemble(projectId, p);
  partsOf.set(composed, p);
  return composed;
}

/** `from` with its room parts read again now; null where this process did not compose it. */
export async function recomposeRoomParts(
  deviceId: string,
  projectId: string,
  from: OwedComposed,
  signal?: AbortSignal,
): Promise<OwedComposed | null> {
  const parts = partsOf.get(from);
  if (!parts) return null;
  return withReadMemo(() =>
    composeOwed(deviceId, projectId, signal, { parts, reread: ROOM_PARTS }),
  );
}

async function assemble(projectId: string, p: OwedParts): Promise<OwedComposed> {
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
    ...landedApart(p.landedWork),
    wedgedWork: p.wedgedWork,
    marks: p.merges.marks,
    filings: p.merges.filings,
    recordings: p.merges.recordings,
    requests,
    carriers,
    intakeFailures,
    unhandledRoomMessages: p.unhandledRoomMessages,
    cases: p.cases,
    casesUntold: p.casesUntold,
    roomAsks: p.roomAsks,
    requestSlips: slipsStillOwed(p.requestSlips, p.roomAsks),
    ownerWaitsToRaise: p.ownerWaits.filter((o) => !o.raisedAt),
    ownerWaitsHeld: p.ownerWaits.filter((o) => o.raisedAt),
    idle: await part('idle', () => idleOwed(projectId, admissibleNow)),
    slotShortfall: p.slotShortfall,
    ...p.roomsSaid,
    staleWork: p.staleWork,
    unaskedWaits: p.unaskedWaits,
    personQuestions: p.personQuestions,
    parkAnswers: p.parkAnswers,
    ruleFindings: p.ruleFindings,
    productDebt: p.productDebt,
    stoppedDeploys: p.stoppedDeploys,
    releaseRunsEnded: p.releaseRunsEnded,
    cleanupLeft: p.cleanupLeft,
    reviews: p.reviews,
    ...p.liveChecks,
    ...heldApart(p.releaseHolds, p.standings),
    endedRunHolds: p.endedRunHolds,
    contentLanguage: p.contentLanguage,
  });
  const waits = waitsOf(p.releaseActs, standingDue, p.channel.builderRuns);
  return { admissibleNow, owedNow, mode: p.mode, slots: p.slots, waits };
}

/** Landed work a decision gives another to record is said as held on them, never asked (ISS-2392). */
function landedApart(rows: OwedParts['landedWork']): Pick<Owed, 'landedWork' | 'landedWorkHeld'> {
  return {
    landedWork: rows.filter((l) => !l.recordBy),
    landedWorkHeld: rows.flatMap((l) => (l.recordBy ? [{ ...l, recordBy: l.recordBy }] : [])),
  };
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
