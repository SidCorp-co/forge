// Forge keeps a room session alive (ISS-1678, REQ-121 BC-5). For each room holding a session, whether
// or not its binding names a `roomSession` (the default minutes then apply), one pass reads two
// faults: the session is down (none declared, or it ended, failed or was cancelled), or a member's
// message stands unanswered past the binding's minutes (`roomSession.unansweredMinutes`, default
// `ROOM_SESSION_DEFAULTS`). A session that has lost its MCP connection is alive on its box and
// answers nothing, so it reads as the second fault: Forge has no other signal of it for a chat
// session, and names none it cannot read.
//
// A fault restarts the session (it is let go of and the room is warmed, which declares a new one),
// recorded on the room as `room_session_restart`. A restart that did not end the fault is a failed
// one: counted since the room's last session reply or recovery. After `restartsBeforeOwnerTold`
// failed restarts the project's technical channel is told once and Forge restarts no more until the
// session answers; a room the fault left is recorded as `room_session_recovered`, which ends the count.
// Core posts nothing in the room, and says nothing to anyone while a restart is still working.

import { ROOM_SESSION_DEFAULTS } from '@forge/contracts/support';
import { and, desc, eq, gt, isNull, max, sql } from 'drizzle-orm';
import { sessionRowById } from '../agent-sessions/index.js';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { supportSessionTurns } from '../db/schema-support-turns.js';
import { logger } from '../lib/logger.js';
import { tellRoomNotice } from './last-resort.js';
import { ENDED } from './room-session.js';
import { keptMinutesOf } from './room-session-config.js';
import { letGoOfEndedSession, roomIsBound } from './rooms.js';
import { insertAction, type RoomRow, roomById, roomsHoldingSessions } from './store.js';
import { settlesThread } from './thread-answer.js';
import { waitsOnAnswer } from './turn-retry.js';
import { warmSupportRoom } from './warm.js';

/** The thread core's own records of a room session's keeping are written in: no member's, never posted. */
export const ROOM_SESSION_THREAD = 'check-room-session';
export const RESTART_TOOL = 'room_session_restart';
export const RECOVERED_TOOL = 'room_session_recovered';
export const OWNER_TOLD_TOOL = 'room_session_owner_told';

/** A fault is read down this long after the last restart before another is tried: a warm-up takes about a minute. */
export const DOWN_RESTART_GAP_MS = 60_000;

/** A message older than this is no one's wait any more; it restarts nothing. */
const STALE_AFTER_MS = 24 * 60 * 60_000;

export type Fault =
  | { kind: 'down'; detail: string }
  | { kind: 'unanswered'; detail: string; minutes: number };

/** What one pass of a room did. */
export type Kept = 'healthy' | 'recovered' | 'waiting' | 'restarted' | 'owner-told' | 'held';

/** What a pass reads of a room: its faults and its history of restarts. */
export interface KeepFacts {
  fault: Fault | null;
  unansweredMinutes: number;
  /** Restarts since the room's last session reply or recovery. */
  failedRestarts: number;
  lastRestartAt: Date | null;
  ownerTold: boolean;
  /** A restart or a fault has stood since the last recovery, so a healthy read ends it. */
  restartsStand: boolean;
}

/**
 * The one decision, over what was read: nothing to do (`healthy`), end a count a fault left
 * (`recovered`), let a restart already made work (`waiting`), restart (`restarted`), tell the owner
 * (`owner-told`), or hold, the owner told and nothing restarted until the session answers (`held`).
 */
export function keepDecision(facts: KeepFacts, now: Date): Kept {
  if (!facts.fault) return facts.restartsStand ? 'recovered' : 'healthy';
  if (facts.failedRestarts >= ROOM_SESSION_DEFAULTS.restartsBeforeOwnerTold) {
    return facts.ownerTold ? 'held' : 'owner-told';
  }
  const gap = facts.fault.kind === 'down' ? DOWN_RESTART_GAP_MS : facts.unansweredMinutes * 60_000;
  if (facts.lastRestartAt && now.getTime() - facts.lastRestartAt.getTime() < gap) return 'waiting';
  return 'restarted';
}

// A message whose session asked a project's master (`master_ask`) and whose facts have not come
// (`master_tell`) is waiting on the master, not on the session: it is no fault for
// `ROOM_SESSION_DEFAULTS.masterAskMinutes`, after which an unanswered ask reads as one again.
const UNANSWERED_SQL = (roomId: string, cutoff: Date, floor: Date, askFloor: Date) => sql`
  SELECT a.thread, a.input, a.created_at
    FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
   WHERE a.room_id = ${roomId} AND a.kind = 'message_in' AND a.actor_kind = 'member'
     AND NOT (COALESCE(a.output, '{}'::jsonb) ? 'dropped')
     AND a.created_at <= ${cutoff.toISOString()}::timestamptz
     AND a.created_at > ${floor.toISOString()}::timestamptz
     AND NOT EXISTS (
       SELECT 1 FROM support_actions k
        WHERE k.room_id = a.room_id AND k.thread = a.thread AND k.tool = 'master_ask'
          AND k.created_at > a.created_at
          AND k.created_at > ${askFloor.toISOString()}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM support_actions t
             WHERE t.room_id = k.room_id AND t.thread = k.thread AND t.tool = 'master_tell'
               AND t.created_at > k.created_at))
     AND NOT EXISTS (
       SELECT 1 FROM support_actions JOIN support_rooms h ON h.id = support_actions.room_id
        WHERE h.rid = r.rid AND support_actions.thread = a.thread
          AND support_actions.created_at > a.created_at AND ${settlesThread})
   ORDER BY a.created_at ASC
`;

/** Every member message that waits on an answer and has waited past `minutes`, oldest first. */
export async function unansweredMessages(
  roomId: string,
  minutes: number,
  now: Date,
): Promise<{ at: Date; thread: string }[]> {
  const cutoff = new Date(now.getTime() - minutes * 60_000);
  const floor = new Date(now.getTime() - STALE_AFTER_MS);
  const askFloor = new Date(now.getTime() - ROOM_SESSION_DEFAULTS.masterAskMinutes * 60_000);
  const rows = (await db.execute(UNANSWERED_SQL(roomId, cutoff, floor, askFloor))) as unknown as {
    thread: string;
    input: unknown;
    created_at: Date | string;
  }[];
  return rows
    .filter((row) => waitsOnAnswer({ thread: row.thread, input: row.input as never }))
    .map((row) => ({ at: new Date(row.created_at), thread: row.thread }));
}

/** The oldest of them, or null. */
export async function oldestUnanswered(
  roomId: string,
  minutes: number,
  now: Date,
): Promise<{ at: Date; thread: string } | null> {
  return (await unansweredMessages(roomId, minutes, now))[0] ?? null;
}

/**
 * A session that is working now is no fault: its turn opened inside the wait, or it posted or acted
 * inside it. A restart would cut that turn (ISS-1678). A turn open longer than the wait is the
 * stalled one the keeper exists for, and still reads as a fault.
 */
async function sessionIsLive(room: RoomRow, sessionId: string, minutes: number, now: Date) {
  const since = new Date(now.getTime() - minutes * 60_000);
  const [turn] = await db
    .select({ id: supportSessionTurns.id })
    .from(supportSessionTurns)
    .where(
      and(
        eq(supportSessionTurns.sessionId, sessionId),
        isNull(supportSessionTurns.endedAt),
        gt(supportSessionTurns.startedAt, since),
      ),
    )
    .limit(1);
  if (turn) return true;
  const [acted] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.actorKind, 'session'),
        gt(supportActions.createdAt, since),
        sql`${supportActions.createdAt} <= ${now.toISOString()}::timestamptz`,
      ),
    )
    .limit(1);
  return Boolean(acted);
}

async function faultOf(room: RoomRow, minutes: number, now: Date): Promise<Fault | null> {
  const session = room.sessionId ? await sessionRowById(room.sessionId) : null;
  if (!session) return { kind: 'down', detail: 'the room holds no session' };
  if (ENDED.has(session.status)) {
    return {
      kind: 'down',
      detail: `the session is ${session.status}${session.failureReason ? ` (${session.failureReason})` : ''}`,
    };
  }
  const waiting = await oldestUnanswered(room.id, minutes, now);
  if (waiting && !(await sessionIsLive(room, session.id, minutes, now))) {
    const waited = Math.floor((now.getTime() - waiting.at.getTime()) / 60_000);
    return {
      kind: 'unanswered',
      minutes: waited,
      detail: `a message has stood unanswered for ${waited} minutes (the room allows ${minutes})`,
    };
  }
  return null;
}

/** The room's history of restarts since its last session reply or recovery. */
async function historyOf(roomId: string): Promise<{
  failedRestarts: number;
  lastRestartAt: Date | null;
  ownerTold: boolean;
}> {
  const [marks] = await db
    .select({ at: max(supportActions.createdAt) })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        sql`(${supportActions.tool} = ${RECOVERED_TOOL} OR (${supportActions.kind} = 'reply' AND ${supportActions.actorKind} = 'session'))`,
      ),
    );
  const since = marks?.at ?? new Date(0);
  const rows = await db
    .select({ tool: supportActions.tool, at: supportActions.createdAt })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'operation'),
        sql`${supportActions.tool} IN (${RESTART_TOOL}, ${OWNER_TOLD_TOOL})`,
        gt(supportActions.createdAt, since),
      ),
    )
    .orderBy(desc(supportActions.createdAt));
  const restarts = rows.filter((r) => r.tool === RESTART_TOOL);
  return {
    failedRestarts: restarts.length,
    lastRestartAt: restarts[0]?.at ?? null,
    ownerTold: rows.some((r) => r.tool === OWNER_TOLD_TOOL),
  };
}

const record = (room: RoomRow, tool: string, output: Record<string, unknown>) =>
  insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: ROOM_SESSION_THREAD,
    kind: 'operation',
    actorKind: 'core',
    tool,
    output,
  });

/** One pass over one room: read it, decide, act, record. A binding without a `roomSession` keeps its session on the default minutes. */
export async function keepRoomSession(
  roomId: string,
  now: Date = new Date(),
): Promise<Kept | null> {
  const room = await roomById(roomId);
  if (!room || !(await roomIsBound(room))) return null;
  const minutes = await keptMinutesOf(room);
  if (minutes === null) return null;
  const fault = await faultOf(room, minutes, now);
  const history = await historyOf(room.id);
  const restartsStand = history.failedRestarts > 0 || history.ownerTold;
  const verdict = keepDecision(
    { fault, unansweredMinutes: minutes, restartsStand, ...history },
    now,
  );
  if (verdict === 'recovered') {
    await record(room, RECOVERED_TOOL, { restarts: history.failedRestarts });
  } else if (verdict === 'restarted' && fault) {
    await record(room, RESTART_TOOL, {
      fault: fault.kind,
      detail: fault.detail,
      n: history.failedRestarts + 1,
    });
    if (room.sessionId) await letGoOfEndedSession(room, room.sessionId);
    logger.warn({ roomId: room.id, fault }, 'support: a room session is restarted');
    await warmSupportRoom(room.id, 'online');
  } else if (verdict === 'owner-told' && fault) {
    const said = await tellRoomNotice(
      room,
      'turn_failed',
      `its room session failed ${ROOM_SESSION_DEFAULTS.restartsBeforeOwnerTold} restarts in a row (${fault.detail}), and Forge restarts it no more until it answers`,
    );
    await record(room, OWNER_TOLD_TOOL, {
      fault: fault.kind,
      noticeSent: said.posted,
      why: said.posted ? null : said.why,
    });
  }
  return verdict;
}

/** The sweep (a process timer): every room holding a session is read and kept, `roomSession` named or not. */
export async function superviseRoomSessions(now: Date = new Date()): Promise<number> {
  let acted = 0;
  for (const room of await roomsHoldingSessions()) {
    try {
      const out = await keepRoomSession(room.id, now);
      if (out === 'restarted' || out === 'owner-told') acted += 1;
    } catch (err) {
      logger.error({ err, roomId: room.id }, 'support: keeping a room session failed');
    }
  }
  return acted;
}
