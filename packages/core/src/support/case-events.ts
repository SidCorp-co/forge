// Events feed the case, and the room hears once (ISS-1535 part B, REQ-111 and REQ-112; owner
// 2026-12-03: "it is spamming terribly"). The facts a master hands a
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

import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { type ActionRow, insertAction, type NewAction } from './store.js';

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
 * waiting events held to the same moment. Nothing is handed to a turn here. Answers the recorded row,
 * or null where nothing was recorded.
 */
export async function recordCaseEvent(
  action: NewAction & { kind: 'message_in' },
  now: Date = new Date(),
): Promise<ActionRow | null> {
  const settleAt = new Date(now.getTime() + settleSeconds() * 1000);
  const row = await insertAction({
    ...action,
    output: { ...((action.output as object | null) ?? {}), [SETTLE_KEY]: settleAt.toISOString() },
  });
  if (!row) return null;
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
  return row;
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
