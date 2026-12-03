// Events feed the case, and the room hears once (ISS-1535 part B, REQ-111 and REQ-112; owner
// 2026-12-03: "it is spamming terribly"). A master's answer to an ask, the facts a master hands a
// thread and a followed item's result each used to be handed to the room's session the moment they
// were recorded, so each one opened a turn of its own and each turn could post again: 145 of 306 turns
// measured over 48 hours were started by such an event, and 59 of them posted.
//
// Now each is recorded as before, with when it may go: a settle window kept as `output.settleAt`
// on the waiting row. The window is a quiet one: every event that lands in a thread pushes the thread's
// waiting events out again (to at most `SUPPORT_CASE_SETTLE_MAX_SECONDS` from the first), so a burst of
// N events is handed as one turn, and it is handed with whatever else the thread holds. A person's
// message does not wait on the window: the turn it opens takes the held events with it, as the case's
// context. The recovery sweep (`support.room-drain`, every two seconds) hands on what the window
// released. Core refuses nothing and says nothing here: it moves when a turn starts, never what a
// turn is told or whether the agent posts.
//
// An ask the master leaves unanswered past `SUPPORT_MASTER_ASK_BOUND_MINUTES` is handed back the same
// way, as a fact of the case, so the turn that asked continues rather than ending on "waiting".

import { SUPPORT_MASTER_ASK_BOUND_MINUTES } from '@forge/contracts/support-master-ask';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { supportMasterAsks } from '../db/schema-support-asks.js';
import { logger } from '../lib/logger.js';
import { knownThread } from './outcome.js';
import { insertAction, type NewAction, roomById } from './store.js';

/**
 * How long a thread's events are quiet before they go as one turn. A master answers in rounds seconds
 * to minutes apart and a room turn runs a minute or two, so a window shorter than that opens a turn
 * per answer, and a longer one makes a person wait on facts the agent already holds.
 */
export const SUPPORT_CASE_SETTLE_SECONDS = 90;

/**
 * The window in force: the constant, or the whole seconds `SUPPORT_CASE_SETTLE_SECONDS` names where a
 * test run shortens it so a file that is not about the window reads its events at once. A value that
 * is not a whole number of seconds is ignored, never guessed at.
 */
const settleSeconds = (): number => {
  const set = process.env.SUPPORT_CASE_SETTLE_SECONDS;
  return set !== undefined && /^[0-9]+$/.test(set) ? Number(set) : SUPPORT_CASE_SETTLE_SECONDS;
};

/** The longest a stream of events may hold the first of them: past it the thread goes with what it has. */
export const SUPPORT_CASE_SETTLE_MAX_SECONDS = 600;

const SETTLE_KEY = 'settleAt';
/** The key as an SQL literal: a bound parameter cannot stand beside the jsonb `?` operator. */
const KEY = sql.raw(`'${SETTLE_KEY}'`);

/** A waiting row an event holds inside its settle window. */
export const SETTLING = sql`((COALESCE(${supportActions.output}, '{}'::jsonb) ? ${KEY})
  AND (${supportActions.output}->>${KEY})::timestamptz > now())`;

/**
 * Record an event for a case: a `message_in` of core held for the settle window, the thread's earlier
 * waiting events held to the same moment. Nothing is handed to a turn here.
 */
export async function recordCaseEvent(
  action: NewAction & { kind: 'message_in' },
  now: Date = new Date(),
): Promise<boolean> {
  const settleAt = new Date(now.getTime() + settleSeconds() * 1000);
  const row = await insertAction({
    ...action,
    output: { ...((action.output as object | null) ?? {}), [SETTLE_KEY]: settleAt.toISOString() },
  });
  if (!row) return false;
  // the quiet window: earlier events of the thread still waiting go out with this one, within the cap
  await db
    .update(supportActions)
    .set({
      output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || jsonb_build_object(${KEY},
        to_char(LEAST(${settleAt.toISOString()}::timestamptz,
          ${supportActions.createdAt} + ${SUPPORT_CASE_SETTLE_MAX_SECONDS} * interval '1 second')
          AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`,
    })
    .where(
      and(
        eq(supportActions.roomId, row.roomId),
        eq(supportActions.thread, row.thread),
        eq(supportActions.kind, 'message_in'),
        isNull(supportActions.deliveredAt),
        sql`COALESCE(${supportActions.output}, '{}'::jsonb) ? ${KEY}`,
        sql`${supportActions.id} <> ${row.id}`,
      ),
    );
  return true;
}

/**
 * Whether every message a room waits on is an event inside its window: a running turn is then written
 * nothing, and the window's end hands the burst on. A room that also waits on a person's message, or on
 * a message backing off from a failed try, is not held by it.
 */
export async function onlySettling(roomId: string): Promise<boolean> {
  const rows = await db
    .select({ settling: sql<boolean>`${SETTLING}` })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        isNull(supportActions.deliveredAt),
      ),
    );
  return rows.length > 0 && rows.every((r) => r.settling);
}

/** The note a room's session is handed where its ask went unanswered past the bound: a fact of the case. */
export function askTimedOutNote(question: string): string {
  return `Your ask has had no answer in ${SUPPORT_MASTER_ASK_BOUND_MINUTES} minutes: "${question.slice(0, 200)}". Nothing is known from it yet. That is the next round of the case, not its outcome: read what your own acts reach, ask again with support.ask_master carrying the case as you hold it, or, where only the person holds the missing fact, ask them that one thing.`;
}

let lastTimeoutSweep = 0;

/**
 * Hand a session each ask unanswered past the bound, once (a process sweep): the turn that asked is
 * continued by a fact where it would otherwise stand waiting. Read at most once a minute.
 */
export async function timeOutAsks(now: Date = new Date()): Promise<number> {
  if (now.getTime() - lastTimeoutSweep < 60_000) return 0;
  lastTimeoutSweep = now.getTime();
  const cutoff = new Date(now.getTime() - SUPPORT_MASTER_ASK_BOUND_MINUTES * 60_000);
  const late = await db
    .select()
    .from(supportMasterAsks)
    .where(
      and(
        isNull(supportMasterAsks.answeredAt),
        sql`${supportMasterAsks.askedAt} < ${cutoff.toISOString()}::timestamptz`,
        sql`${supportMasterAsks.askedAt} > ${new Date(now.getTime() - 24 * 3_600_000).toISOString()}::timestamptz`,
      ),
    )
    .limit(50);
  let handed = 0;
  for (const ask of late) {
    try {
      const room = await roomById(ask.roomId);
      if (!room) continue;
      const recorded = await recordCaseEvent(
        {
          roomId: room.id,
          projectId: room.projectId,
          conversationId: await knownThread(room, ask.thread),
          thread: ask.thread,
          kind: 'message_in',
          actorKind: 'core',
          input: { note: askTimedOutNote(ask.question), askTimeout: ask.id },
          // one per ask: a later sweep finds it recorded and adds nothing
          externalId: `master-ask-timeout:${ask.id}`,
        },
        now,
      );
      if (recorded) handed += 1;
    } catch (err) {
      logger.error({ err, askId: ask.id }, 'support: an unanswered ask could not be handed back');
    }
  }
  return handed;
}
