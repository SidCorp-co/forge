/**
 * The writes of the case conversation record (ISS-1536, REQ-110): open a case, say something in it,
 * seat another participant. Each runs in one transaction under the case's lock and answers an
 * outcome: the refusals it names with nothing written, or the case as every face reads it. The
 * guards are `rules.ts`, who may act is `access.ts`, the reads `read.ts`.
 */

import {
  CASE_ROLE_PERMISSION,
  type CaseRefusal,
  type CaseRoomMessage,
  type CaseView,
  type JoinCaseRequest,
  type OpenCaseRequest,
  overtakenEntry,
  type SayCaseRequest,
} from '@forge/contracts/cases';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { caseMessages, caseParticipants, cases } from '../db/schema-cases.js';
import { projects } from '../db/schema-projects.js';
import { lockXact } from '../lib/advisory-lock.js';
import { emitEvent } from '../outbox/index.js';
import { type CaseActor, caseReader, holdsSeat, permissionOfRole } from './access.js';
import { adminSeatAbsence } from './admin-seat.js';
import { isKeepMovingTitle } from './keep-moving-title.js';
import { caseOrders } from './order-port.js';
import { caseRowOf, caseView, projectsOfCase, seatOfRow, seatsOf } from './read.js';
import {
  approverOrderRefusal,
  type CaseFacts,
  cannotSayRefusal,
  holderOf,
  notHeldRefusal,
  notSeatedRefusal,
  orderNotWaitingRefusal,
  resolvedRefusal,
  type Seat,
  sameSeat,
  sayMove,
  seatOf,
  seatTakenRefusal,
} from './rules.js';
import { seatAbsence } from './seat-absence.js';

export type CaseOutcome = { ok: true; value: CaseView } | { ok: false; refusals: CaseRefusal[] };

const no = (refusal: CaseRefusal): CaseOutcome => ({ ok: false, refusals: [refusal] });

const notFound = (caseId: string): CaseRefusal => ({
  code: 'CASE_NOT_FOUND',
  path: '/caseId',
  detail: `no case ${caseId} is readable with this credential`,
});

/** A peer master's project must exist: the foreign key would otherwise answer 500. */
async function unknownProjects(seats: readonly Seat[]): Promise<Seat | null> {
  const peers = seats.filter((s) => s.role === 'peer_master');
  if (peers.length === 0) return null;
  const found = await db
    .select({ id: projects.id })
    .from(projects)
    .where(inArray(projects.id, [...new Set(peers.map((p) => p.projectId))]));
  const known = new Set(found.map((f) => f.id));
  return peers.find((p) => !known.has(p.projectId)) ?? null;
}

async function absentSeatRefusal(seat: Seat): Promise<CaseRefusal | null> {
  const why =
    seat.role === 'admin_agent'
      ? await adminSeatAbsence(seat.projectId)
      : await seatAbsence(seat.projectId, seat.role);
  if (!why) return null;
  return {
    code: 'CASE_WAIT_TARGET_INVALID',
    path: '/waitOn',
    detail: `${why}, so a case waiting on the ${seat.role} is owed by nobody. Wait on the master, on the owner with options and a recommendation, or on a peer_master you seated; nothing was written`,
  };
}

const unknownProjectRefusal = (seat: Seat, path: string): CaseRefusal => ({
  code: 'CASE_PEER_PROJECT_INVALID',
  path,
  detail: `project ${seat.projectId} does not exist: a peer_master names the project it acts for`,
});

export async function openCase(
  actor: CaseActor,
  projectId: string,
  req: OpenCaseRequest,
  origin?: CaseRoomMessage,
): Promise<CaseOutcome> {
  const cannot = cannotSayRefusal(req.as);
  if (cannot) return no(cannot);
  const opener = seatOf({ role: req.as }, projectId, '/as');
  if ('refusal' in opener) return no(opener.refusal);
  const order = req.order ?? null;
  const held = await holdsSeat(actor, opener.seat, order);
  const notHeld = notHeldRefusal(opener.seat, held, permissionOfRole(req.as) ?? '');
  if (notHeld) return no(notHeld);

  const seats: Seat[] = [opener.seat];
  for (const [i, s] of (req.seats ?? []).entries()) {
    const seat = seatOf(s, projectId, `/seats/${i}`);
    if ('refusal' in seat) return no(seat.refusal);
    if (!seats.some((x) => sameSeat(x, seat.seat))) seats.push(seat.seat);
  }
  if (order !== null && !seats.some((s) => s.role === 'approver')) {
    seats.push({ role: 'approver', projectId });
  }
  const noOrder = approverOrderRefusal(seats, order, '/seats');
  if (noOrder) return no(noOrder);
  if (order !== null && !(await caseOrders().waitingOrder(projectId, order))) {
    return no(orderNotWaitingRefusal(order));
  }
  const missing = await unknownProjects(seats);
  if (missing) return no(unknownProjectRefusal(missing, '/seats'));
  const now = new Date();
  if (req.followUpAt && new Date(req.followUpAt).getTime() <= now.getTime()) {
    return no({
      code: 'CASE_FOLLOW_UP_PAST',
      path: '/followUpAt',
      detail: `followUpAt ${req.followUpAt} is not in the future: name the moment whoever holds the case looks again`,
    });
  }
  // the opening message may already hand the case to a seat: the same guards a later say meets
  const opening = openingMove(projectId, opener.seat, seats, req, now);
  if ('refusal' in opening) return no(opening.refusal);
  const { move } = opening;
  if (move.waitingOn) {
    const gone = await unknownProjects([move.waitingOn]);
    if (gone) return no(unknownProjectRefusal(gone, '/waitOn'));
    const absent = await absentSeatRefusal(move.waitingOn);
    if (absent) return no(absent);
  }

  const id = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(cases)
      .values({
        projectId,
        title: req.title,
        openedByRole: req.as,
        state: move.state,
        waitingOnRole: move.waitingOn?.role ?? null,
        waitingOnProjectId: move.waitingOn?.projectId ?? null,
        followUpAt: req.followUpAt ? new Date(req.followUpAt) : null,
        orderId: order,
        originRid: origin?.rid ?? null,
        originThread: origin?.thread ?? null,
        originMessageId: origin?.message ?? null,
        lastSeq: 1,
      })
      .returning({ id: cases.id });
    if (!row) throw new Error('cases: the insert of a case returned no row');
    await tx.insert(caseParticipants).values(seats.map((s) => ({ caseId: row.id, ...s })));
    await tx.insert(caseMessages).values({
      caseId: row.id,
      seq: 1,
      authorRole: opener.seat.role,
      authorProjectId: opener.seat.projectId,
      authorUserId: actor.userId,
      move: move.move,
      body: req.message,
      options: req.options ?? null,
      recommendation: req.recommendation ?? null,
    });
    if (move.waitingOn) await emitSeatWoken(tx, row.id, projectId, move.waitingOn, 'waiting');
    if (inNeedsYou(move.waitingOn)) await emitNeedsYouWaitMoved(tx, row.id, projectId);
    return row.id;
  });
  if (order !== null && move.waitingOn?.role === 'approver') {
    await caseOrders().tellApprovers({
      projectId,
      orderId: order,
      caseId: id,
      seq: 1,
      title: req.title,
      message: req.message,
    });
  }
  const row = await caseRowOf(id);
  if (!row) throw new Error(`cases: case ${id} vanished after its own commit`);
  return { ok: true, value: await caseView(row) };
}

/** The fact the master-wake consumer reads: this seat now holds the case (a wait named it, or its follow-up time came). */
export const emitSeatWoken = (
  tx: Tx,
  caseId: string,
  projectId: string,
  seat: Seat,
  why: 'waiting' | 'follow_up',
) =>
  emitEvent(tx, 'case.seatWoken', {
    caseId,
    projectId,
    seat: { role: seat.role, projectId: seat.projectId },
    why,
  });

const inNeedsYou = (s: Seat | null) => s?.role === 'owner' || s?.role === 'admin_agent';

/**
 * A Needs-you list changed: a case began to wait on the owner or the admin agent, or stopped (an
 * answer, a resolve, a hand to another seat). It is the event every other settled act reports, so the workspace's Activity
 * and the project's open pages read the list again (`activity/settle-events.ts`, act `case.answer`).
 */
const emitNeedsYouWaitMoved = (tx: Tx, caseId: string, projectId: string) =>
  emitEvent(tx, 'decision.settled', { projectId, act: 'case.answer', subject: caseId });

/** What the opening message does to a new case: a plain say, or the wait it names, judged as a later say is. */
function openingMove(
  projectId: string,
  opener: Seat,
  seats: readonly Seat[],
  req: OpenCaseRequest,
  now: Date,
) {
  const say: SayCaseRequest = {
    as: req.as,
    body: req.message,
    ...(req.waitOn ? { waitOn: req.waitOn } : {}),
    ...(req.options ? { options: req.options } : {}),
    ...(req.recommendation ? { recommendation: req.recommendation } : {}),
    ...(req.followUpAt ? { followUpAt: req.followUpAt } : {}),
  };
  return sayMove({ projectId, state: 'open', waitingOn: null, seats }, opener, say, now);
}

/** The case under its lock, with the facts the guards read; `null` where the caller may not read it. */
async function lockedFacts(
  tx: Tx,
  actor: CaseActor,
  caseId: string,
): Promise<{ facts: CaseFacts; lastSeq: number; followUpAt: Date | null; title: string } | null> {
  await lockXact(tx, 'cases', caseId);
  const [row] = await tx.select().from(cases).where(eq(cases.id, caseId)).limit(1);
  if (!row) return null;
  const seats = (await seatsOf(caseId)).map(seatOfRow);
  if (!(await caseReader(actor, projectsOfCase(row, seats)))) return null;
  return {
    lastSeq: row.lastSeq,
    followUpAt: row.followUpAt,
    title: row.title,
    facts: {
      projectId: row.projectId,
      state: row.state,
      waitingOn:
        row.waitingOnRole && row.waitingOnProjectId
          ? { role: row.waitingOnRole, projectId: row.waitingOnProjectId }
          : null,
      seats,
      openedBy: row.openedByRole,
      keepMoving: isKeepMovingTitle(row.title),
      orderId: row.orderId,
    },
  };
}

async function answerInLog(
  tx: Tx,
  caseId: string,
  seq: number,
  waitingOn: Seat | null,
): Promise<NonNullable<CaseFacts['answeredIn']>> {
  if (waitingOn?.role !== 'owner') return { ok: false, gap: 'the case waits on no owner' };
  const [entry] = await tx
    .select({ role: caseMessages.authorRole })
    .from(caseMessages)
    .where(and(eq(caseMessages.caseId, caseId), eq(caseMessages.seq, seq)))
    .limit(1);
  if (!entry) return { ok: false, gap: `this case's log holds no entry ${seq}` };
  const [wait] = await tx
    .select({ seq: caseMessages.seq })
    .from(caseMessages)
    .where(and(eq(caseMessages.caseId, caseId), eq(caseMessages.move, 'wait')))
    .orderBy(desc(caseMessages.seq))
    .limit(1);
  if (wait && seq <= wait.seq)
    return {
      ok: false,
      gap: `entry ${seq} was written before his current wait began at entry ${wait.seq}, so it answers an earlier one`,
    };
  if (entry.role !== 'owner' && entry.role !== 'room_agent')
    return {
      ok: false,
      gap: `entry ${seq} was written as the ${entry.role}, not as the owner or the room agent recording his answer`,
    };
  return { ok: true };
}

async function raisedWait(tx: Tx, caseId: string): Promise<CaseFacts['raised']> {
  const [entry] = await tx
    .select({
      role: caseMessages.authorRole,
      projectId: caseMessages.authorProjectId,
      move: caseMessages.move,
    })
    .from(caseMessages)
    .where(and(eq(caseMessages.caseId, caseId), inArray(caseMessages.move, ['wait', 'withdrawn'])))
    .orderBy(desc(caseMessages.seq))
    .limit(1);
  if (!entry) return undefined;
  return {
    by: { role: entry.role, projectId: entry.projectId },
    withdrawn: entry.move === 'withdrawn',
  };
}

/** The refusal in front of every write by a seat: the voice, the seat, the grant, an open case. */
async function seatRefusal(
  actor: CaseActor,
  facts: CaseFacts,
  as: { role: SayCaseRequest['as']; projectId?: string | undefined },
): Promise<{ seat: Seat } | { refusal: CaseRefusal }> {
  const cannot = cannotSayRefusal(as.role);
  if (cannot) return { refusal: cannot };
  const seat = seatOf(as, facts.projectId, '/as');
  if ('refusal' in seat) return seat;
  const unseated = notSeatedRefusal(facts, seat.seat);
  if (unseated) return { refusal: unseated };
  const notHeld = notHeldRefusal(
    seat.seat,
    await holdsSeat(actor, seat.seat, facts.orderId ?? null),
    CASE_ROLE_PERMISSION[as.role as keyof typeof CASE_ROLE_PERMISSION],
  );
  if (notHeld) return { refusal: notHeld };
  const resolved = resolvedRefusal(facts);
  if (resolved) return { refusal: resolved };
  return seat;
}

export async function sayInCase(
  actor: CaseActor,
  caseId: string,
  req: SayCaseRequest,
  ownerWord?: CaseFacts['ownerWord'],
): Promise<CaseOutcome> {
  const pending: {
    ask: { orderId: string; projectId: string; seq: number; title: string } | null;
  } = { ask: null };
  const refusal = await db.transaction(async (tx): Promise<CaseRefusal | null> => {
    const locked = await lockedFacts(tx, actor, caseId);
    if (!locked) return notFound(caseId);
    const as = await seatRefusal(actor, locked.facts, { role: req.as, projectId: req.projectId });
    if ('refusal' in as) return as.refusal;
    const answeredIn = req.answeredIn
      ? await answerInLog(tx, caseId, req.answeredIn, locked.facts.waitingOn)
      : undefined;
    const overtaken = req.takeUp
      ? Boolean(
          overtakenEntry(
            await tx.select().from(caseMessages).where(eq(caseMessages.caseId, caseId)),
            (m) => m.authorRole,
          ),
        )
      : undefined;
    const raised = await raisedWait(tx, caseId);
    const facts = { ...locked.facts, ownerWord, answeredIn, overtaken, raised };
    const made = sayMove(facts, as.seat, req, new Date());
    if ('refusal' in made) return made.refusal;
    const { move } = made;
    if (move.waitingOn) {
      const missing = await unknownProjects([move.waitingOn]);
      if (missing) return unknownProjectRefusal(missing, '/waitOn');
      const absent = req.waitOn ? await absentSeatRefusal(move.waitingOn) : null;
      if (absent) return absent;
    }
    const seq = locked.lastSeq + 1;
    const now = new Date();
    // a time already past was this holder's to act on: acting without naming a new one settles it, so a
    // case does not stay owed on a follow-up the holder has answered
    const followUpAt =
      move.followUpAt === undefined &&
      locked.followUpAt &&
      locked.followUpAt <= now &&
      sameSeat(holderOf(locked.facts), as.seat)
        ? null
        : move.followUpAt;
    await tx.insert(caseMessages).values({
      caseId,
      seq,
      authorRole: as.seat.role,
      authorProjectId: as.seat.projectId,
      authorUserId: actor.userId,
      move: move.move,
      body: req.body,
      options: req.options ?? null,
      recommendation: req.recommendation ?? null,
      evidence: req.overtaken?.evidence ?? req.withdraw?.evidence ?? null,
      reason: req.withdraw?.reason ?? null,
    });
    await tx
      .update(cases)
      .set({
        state: move.state,
        waitingOnRole: move.waitingOn?.role ?? null,
        waitingOnProjectId: move.waitingOn?.projectId ?? null,
        outcome: move.outcome,
        resolvedAt: move.state === 'resolved' ? new Date() : null,
        ...(followUpAt === undefined ? {} : { followUpAt, followUpWokenAt: null }),
        lastSeq: seq,
        updatedAt: now,
      })
      .where(eq(cases.id, caseId));
    // the wait's seat is told once, when the wait is made: a say that leaves it waiting on the same seat wakes nobody
    const was = locked.facts.waitingOn;
    if (move.move !== 'withdrawn' && move.waitingOn && !(was && sameSeat(was, move.waitingOn))) {
      await emitSeatWoken(tx, caseId, locked.facts.projectId, move.waitingOn, 'waiting');
      if (move.waitingOn.role === 'approver' && locked.facts.orderId) {
        pending.ask = {
          orderId: locked.facts.orderId,
          projectId: locked.facts.projectId,
          seq,
          title: locked.title,
        };
      }
    }
    // a master's say reaches the room agent that asked it, in the thread it asked from (ISS-1606)
    if (
      move.move !== 'overtaken' &&
      move.move !== 'withdrawn' &&
      ['master', 'peer_master', 'admin_agent'].includes(as.seat.role)
    ) {
      await emitEvent(tx, 'case.masterSaid', {
        caseId,
        projectId: locked.facts.projectId,
        seq,
      });
    }
    // the list reads again when a wait that stands on it begins or ends
    if (inNeedsYou(was) !== inNeedsYou(move.waitingOn) || req.overtaken || req.takeUp) {
      await emitNeedsYouWaitMoved(tx, caseId, locked.facts.projectId);
    }
    return null;
  });
  if (refusal) return no(refusal);
  if (pending.ask) await caseOrders().tellApprovers({ ...pending.ask, caseId, message: req.body });
  return readCase(actor, caseId);
}

export async function joinCase(
  actor: CaseActor,
  caseId: string,
  req: JoinCaseRequest,
): Promise<CaseOutcome> {
  const refusal = await db.transaction(async (tx): Promise<CaseRefusal | null> => {
    const locked = await lockedFacts(tx, actor, caseId);
    if (!locked) return notFound(caseId);
    const as = await seatRefusal(actor, locked.facts, { role: req.as, projectId: req.projectId });
    if ('refusal' in as) return as.refusal;
    const seat = seatOf(req.seat, locked.facts.projectId, '/seat');
    if ('refusal' in seat) return seat.refusal;
    const taken = seatTakenRefusal(locked.facts, seat.seat);
    if (taken) return taken;
    const noOrder = approverOrderRefusal([seat.seat], locked.facts.orderId ?? null, '/seat');
    if (noOrder) return noOrder;
    const missing = await unknownProjects([seat.seat]);
    if (missing) return unknownProjectRefusal(missing, '/seat/projectId');
    await tx.insert(caseParticipants).values({ caseId, ...seat.seat });
    await tx.update(cases).set({ updatedAt: new Date() }).where(eq(cases.id, caseId));
    return null;
  });
  if (refusal) return no(refusal);
  return readCase(actor, caseId);
}

/** One case with its seats and log, `after` keeping only the log past that number; unreadable reads as absent. */
export async function readCase(actor: CaseActor, caseId: string, after = 0): Promise<CaseOutcome> {
  const row = await caseRowOf(caseId);
  if (!row) return no(notFound(caseId));
  const seats = (await seatsOf(caseId)).map(seatOfRow);
  if (!(await caseReader(actor, projectsOfCase(row, seats)))) return no(notFound(caseId));
  return { ok: true, value: await caseView(row, after) };
}
