// Forge keeps a room session alive (ISS-1678, REQ-121 BC-5). For each room holding a session, whether
// or not its binding names a `roomSession` (the default minutes then apply), one pass reads two
// faults: the session is down (none declared, or it ended, failed or was cancelled), or a member's
// message stands unanswered past the binding's minutes (`roomSession.unansweredMinutes`, default
// `ROOM_SESSION_DEFAULTS`). A session that has lost its MCP connection is alive on its box and
// answers nothing, so it reads as the second fault: Forge has no other signal of it for a chat
// session, and names none it cannot read.
//
// A message that stands unanswered is first put to the live session (ISS-1678, owner 2026-12-09): a
// turn names it, and the session answers it or marks it as needing no reply (`support.silent`, with
// a short reason, recorded on the thread with who and when; a marked message is never unanswered
// again, and the keeper does not limit marking). A turn that ends after the ask without settling the
// message is no answer to it (ISS-1792): the message stands, so it is put to the session again each
// `ASKS_BEFORE_HUNG` times at most, a message a completed turn left unanswered (`turn_unanswered`, handed to
// the session no other way) among them. A session that took no turn within the room's minutes of the
// ask, or that ended `ASKS_BEFORE_HUNG` turns without settling it, is hung, and only a hung session is
// restarted: the replacement is asked afresh, and the restarts are counted and named to the owner. A message for another
// named agent or person is no one's wait of this session at all (`turn-retry.ts:owesAnswer`).
//
// A fault restarts the session (it is let go of and the room is warmed, which declares a new one),
// recorded on the room as `room_session_restart`. A restart that did not end the fault is a failed
// one: counted since the room's last session reply or recovery. After `restartsBeforeOwnerTold`
// failed restarts the project's technical channel is told once and Forge restarts no more until the
// session answers; a room the fault left is recorded as `room_session_recovered`, which ends the count.
// Core posts nothing in the room, and says nothing to anyone while a restart is still working.

import { ROOM_SESSION_DEFAULTS } from '@forge/contracts/support';
import { and, count, desc, eq, gt, isNull, max, sql } from 'drizzle-orm';
import { sessionRowById } from '../agent-sessions/index.js';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { supportSessionTurns } from '../db/schema-support-turns.js';
import { logger } from '../lib/logger.js';
import { answersOfConfig, supportConfigOf } from './grants.js';
import { tellRoomNotice } from './last-resort.js';
import { masterVoiceOf } from './master-voice.js';
import { ENDED, standingOfSession } from './room-session.js';
import { ASK_TOOL, askSession } from './room-session-ask-note.js';
import { keptMinutesOf } from './room-session-config.js';
import { letGoOfEndedSession, roomIsBound } from './rooms.js';
import {
  insertAction,
  type RoomRow,
  roomById,
  roomsHoldingSessions,
  sessionRepliedInThread,
} from './store.js';
import { settlesThread } from './thread-answer.js';
import { addressedElsewhere, owesAnswer } from './turn-retry.js';
import { warmSupportRoom } from './warm.js';

/** The thread core's own records of a room session's keeping are written in: no member's, never posted. */
export const ROOM_SESSION_THREAD = 'check-room-session';
export const RESTART_TOOL = 'room_session_restart';
export const RECOVERED_TOOL = 'room_session_recovered';
export const OWNER_TOLD_TOOL = 'room_session_owner_told';
export { ASK_TOOL };

/** How many times one session is asked about one standing message before it reads as hung. */
export const ASKS_BEFORE_HUNG = 3;

/** The most standing messages one pass puts to the session, oldest first. */
const MAX_ASKED_PER_PASS = 20;

/** A fault is read down this long after the last restart before another is tried: a warm-up takes about a minute. */
export const DOWN_RESTART_GAP_MS = 60_000;

/** A message older than this is no one's wait any more; it restarts nothing. */
const STALE_AFTER_MS = 24 * 60 * 60_000;

export type Fault =
  | {
      kind: 'down';
      detail: string;
      /** The room's session policy holds this ended session (`standingOf`): the keeper restarts nothing. */
      held?: true;
    }
  | {
      kind: 'ask';
      detail: string;
      standing: string;
      thread: string;
      message: string | null;
      /** Every other message that stands and this session has not been asked about, oldest first. */
      alsoStanding: { at: Date; thread: string; message: string | null }[];
    }
  | { kind: 'unanswered'; detail: string; minutes: number; standing: string };

/** What one pass of a room did. */
export type Kept =
  | 'healthy'
  | 'recovered'
  | 'asked'
  | 'waiting'
  | 'restarted'
  | 'owner-told'
  | 'held';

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
  if (facts.fault.kind === 'ask') return 'asked';
  if (facts.fault.kind === 'down' && facts.fault.held) return 'held';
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
  SELECT a.thread, a.input, a.created_at, a.external_id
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

/** What a thread's member messages say of whose conversation it is. */
interface ThreadMessage {
  at: Date;
  input: unknown;
}

/**
 * Whether `m`, a message naming no one, is the talk of a thread that was opened to someone else
 * (ISS-1678): its first member message is addressed elsewhere and the session never replied there. A
 * reply by that someone else (Jarvis answering the message put to @jarvis) names no one and is not
 * this session's to answer.
 */
export function inOthersThread(
  m: ThreadMessage,
  threadMessages: readonly ThreadMessage[],
  sessionReplied: boolean,
): boolean {
  if (sessionReplied || addressedElsewhere(m.input)) return false;
  if ((m.input as { addressed?: unknown } | null)?.addressed === 'you') return false;
  const first = [...threadMessages].sort((x, y) => x.at.getTime() - y.at.getTime())[0];
  return Boolean(first && first.at.getTime() < m.at.getTime() && addressedElsewhere(first.input));
}

/**
 * Every member message this room's session owes an answer, past `minutes`, oldest first: addressed to
 * it, or any message in a room answering every message, but never one addressed to another named
 * agent or person, one kept as context, or the talk of a thread opened to someone else (ISS-1678).
 * A message the session settled with `support.silent` is excluded by the query.
 */
export async function unansweredMessages(
  roomId: string,
  minutes: number,
  now: Date,
  answers: 'every-message' | 'mentions' = 'every-message',
): Promise<{ at: Date; thread: string; message: string | null }[]> {
  const cutoff = new Date(now.getTime() - minutes * 60_000);
  const floor = new Date(now.getTime() - STALE_AFTER_MS);
  const askFloor = new Date(now.getTime() - ROOM_SESSION_DEFAULTS.masterAskMinutes * 60_000);
  const rows = (await db.execute(UNANSWERED_SQL(roomId, cutoff, floor, askFloor))) as unknown as {
    thread: string;
    input: unknown;
    created_at: Date | string;
    external_id: string | null;
  }[];
  const owed = rows
    .filter((row) => owesAnswer({ thread: row.thread, input: row.input as never }, answers))
    .map((row) => ({
      at: new Date(row.created_at),
      thread: row.thread,
      input: row.input,
      message: row.external_id,
    }));
  const kept: { at: Date; thread: string; message: string | null }[] = [];
  const threads = new Map<string, { messages: ThreadMessage[]; replied: boolean }>();
  for (const m of owed) {
    if (!threads.has(m.thread)) {
      const all = await db
        .select({ at: supportActions.createdAt, input: supportActions.input })
        .from(supportActions)
        .where(
          and(
            eq(supportActions.roomId, roomId),
            eq(supportActions.thread, m.thread),
            eq(supportActions.kind, 'message_in'),
            eq(supportActions.actorKind, 'member'),
          ),
        );
      threads.set(m.thread, {
        messages: all,
        replied: await sessionRepliedInThread(roomId, m.thread),
      });
    }
    const t = threads.get(m.thread);
    if (t && inOthersThread(m, t.messages, t.replied)) continue;
    kept.push({ at: m.at, thread: m.thread, message: m.message });
  }
  return kept;
}

/** The oldest of them, or null. */
export async function oldestUnanswered(
  roomId: string,
  minutes: number,
  now: Date,
  answers: 'every-message' | 'mentions' = 'every-message',
): Promise<{ at: Date; thread: string; message: string | null } | null> {
  return (await unansweredMessages(roomId, minutes, now, answers))[0] ?? null;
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
    // whether an ended session is replaced is `room-session.ts:standingOf`'s alone
    const { standing } = await standingOfSession(room, session);
    return {
      kind: 'down',
      ...(standing === 'hold' ? { held: true as const } : {}),
      detail: `the session is ${session.status}${session.failureReason ? ` (${session.failureReason})` : ''}`,
    };
  }
  const answers = answersOfConfig(room, await supportConfigOf(room));
  const waiting = await oldestUnanswered(room.id, minutes, now, answers);
  if (!waiting || (await sessionIsLive(room, session.id, minutes, now))) return null;
  const standing = waiting.at.toISOString();
  const asks = await asksOf(room.id, standing, session.id);
  const state = askState(
    asks.lastAt,
    await turnEndedSince(session.id, asks.lastAt),
    minutes,
    now,
    asks.count,
  );
  if (state === 'ask') {
    const alsoStanding: Extract<Fault, { kind: 'ask' }>['alsoStanding'] = [];
    for (const other of (await unansweredMessages(room.id, minutes, now, answers)).slice(
      1,
      MAX_ASKED_PER_PASS,
    )) {
      if (!(await asksOf(room.id, other.at.toISOString(), session.id)).lastAt) {
        alsoStanding.push(other);
      }
    }
    return {
      kind: 'ask',
      standing,
      thread: waiting.thread,
      message: waiting.message,
      alsoStanding,
      detail:
        asks.count > 0
          ? `a message stands unanswered, and the session ended a turn after its ask without settling it: asked again (${asks.count + 1} of ${ASKS_BEFORE_HUNG})`
          : 'a message stands unanswered, and the session is asked to answer or mark it',
    };
  }
  if (state !== 'hung') return null;
  const waited = Math.floor((now.getTime() - waiting.at.getTime()) / 60_000);
  return {
    kind: 'unanswered',
    minutes: waited,
    standing,
    detail:
      asks.lastAt && (await turnEndedSince(session.id, asks.lastAt))
        ? `a message has stood unanswered for ${waited} minutes, and the session ended ${asks.count} turns after being asked about it without answering or marking it`
        : `a message has stood unanswered for ${waited} minutes, and the session took no turn within the ${minutes} after it was asked`,
  };
}

/**
 * Where a standing message is with the session: not yet asked (`ask`), asked and still inside its
 * minutes (`waiting`), asked and no turn ended in them (`hung`, the one fault a restart is for). A
 * turn that ended since the ask settled nothing, or the message would not stand here (the query
 * excludes a reply, a stated silence and an answer elsewhere): so it is asked again after the
 * minutes while the asks are under `ASKS_BEFORE_HUNG` (`ask`), and past them the session is `hung` (ISS-1792,
 * which replaced reading any turn ended after the ask as `answered`).
 */
export function askState(
  askAt: Date | null,
  turnEnded: boolean,
  minutes: number,
  now: Date,
  asked = 1,
): 'ask' | 'waiting' | 'hung' {
  if (!askAt) return 'ask';
  const due = now.getTime() - askAt.getTime() >= minutes * 60_000;
  if (turnEnded) return !due ? 'waiting' : asked < ASKS_BEFORE_HUNG ? 'ask' : 'hung';
  return due ? 'hung' : 'waiting';
}

/**
 * How many times, and when last, the keeper put the standing message (its time) to this session. The
 * ask is the session's: a restarted session is a new one, asked again, so a turn its warm-up took is
 * no answer and the count starts over.
 */
async function asksOf(
  roomId: string,
  standing: string,
  sessionId: string,
): Promise<{ count: number; lastAt: Date | null }> {
  const [row] = await db
    .select({ n: count(), at: max(supportActions.createdAt) })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.tool, ASK_TOOL),
        sql`${supportActions.output}->>'standing' = ${standing}`,
        sql`${supportActions.output}->>'sessionId' = ${sessionId}`,
      ),
    );
  return { count: row?.n ?? 0, lastAt: row?.at ?? null };
}

/** Whether the session ended a turn after `since`: its turn result, answer or mark alike. */
async function turnEndedSince(sessionId: string, since: Date | null): Promise<boolean> {
  if (!since) return false;
  const [turn] = await db
    .select({ id: supportSessionTurns.id })
    .from(supportSessionTurns)
    .where(
      and(eq(supportSessionTurns.sessionId, sessionId), gt(supportSessionTurns.endedAt, since)),
    )
    .limit(1);
  return Boolean(turn);
}

interface MarkRow {
  tool: string | null;
  at: Date;
  output: unknown;
}

/**
 * The restarts and the owner notice that count for a fault, over the room's marks since `since` (its
 * last session reply or recovery). A fault on a standing message (`standing`, the message's time) is
 * counted over that message alone, whatever was replied or recovered since: an unrelated reply is no
 * answer to it, so it neither resets the restarts nor re-arms the owner's notice (ISS-1678).
 */
export function historyFrom(
  rows: readonly MarkRow[],
  since: Date,
  standing: string | null,
): { failedRestarts: number; lastRestartAt: Date | null; ownerTold: boolean } {
  const mine = rows.filter((r) =>
    standing
      ? (r.output as { standing?: string } | null)?.standing === standing
      : r.at.getTime() > since.getTime(),
  );
  const restarts = mine
    .filter((r) => r.tool === RESTART_TOOL)
    .sort((x, y) => y.at.getTime() - x.at.getTime());
  return {
    failedRestarts: restarts.length,
    lastRestartAt: restarts[0]?.at ?? null,
    ownerTold: mine.some((r) => r.tool === OWNER_TOLD_TOOL),
  };
}

/** The room's history of restarts for the fault read, as `historyFrom` counts it. */
async function historyOf(
  roomId: string,
  standing: string | null,
  now: Date,
): Promise<ReturnType<typeof historyFrom>> {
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
  const floor = standing ? new Date(now.getTime() - STALE_AFTER_MS) : since;
  const rows = await db
    .select({
      tool: supportActions.tool,
      at: supportActions.createdAt,
      output: supportActions.output,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'operation'),
        sql`${supportActions.tool} IN (${RESTART_TOOL}, ${OWNER_TOLD_TOOL})`,
        gt(supportActions.createdAt, floor),
      ),
    )
    .orderBy(desc(supportActions.createdAt));
  return historyFrom(rows, since, standing);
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
  // a room its project's master voices runs no session to keep (ISS-1885)
  if (await masterVoiceOf(room)) return null;
  const minutes = await keptMinutesOf(room);
  if (minutes === null) return null;
  const fault = await faultOf(room, minutes, now);
  const history = await historyOf(
    room.id,
    fault?.kind === 'unanswered' ? fault.standing : null,
    now,
  );
  const restartsStand = history.failedRestarts > 0 || history.ownerTold;
  const verdict = keepDecision(
    { fault, unansweredMinutes: minutes, restartsStand, ...history },
    now,
  );
  if (verdict === 'asked' && fault?.kind === 'ask') {
    await askSession(room, fault, minutes, room.sessionId ?? '');
  } else if (verdict === 'recovered') {
    await record(room, RECOVERED_TOOL, { restarts: history.failedRestarts });
  } else if (verdict === 'restarted' && fault) {
    await record(room, RESTART_TOOL, {
      fault: fault.kind,
      detail: fault.detail,
      ...(fault.kind === 'unanswered' ? { standing: fault.standing } : {}),
      n: history.failedRestarts + 1,
    });
    // an ended session is let go of by the room's session policy as the room is warmed; only a hung
    // live one is let go of here
    if (fault.kind !== 'down' && room.sessionId) await letGoOfEndedSession(room, room.sessionId);
    logger.warn({ roomId: room.id, fault }, 'support: a room session is restarted');
    await warmSupportRoom(room.id, fault.kind === 'down' ? 'sweep' : 'online');
  } else if (verdict === 'owner-told' && fault) {
    const said = await tellRoomNotice(
      room,
      'turn_failed',
      `its room session failed ${ROOM_SESSION_DEFAULTS.restartsBeforeOwnerTold} restarts in a row (${fault.detail}), and Forge restarts it no more until it answers`,
    );
    await record(room, OWNER_TOLD_TOOL, {
      fault: fault.kind,
      ...(fault.kind === 'unanswered' ? { standing: fault.standing } : {}),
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
