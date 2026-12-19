// What core recorded for a thread of a room its project's master voices, carried to that master instead of
// to a room session that does not exist (ISS-1885, REQ-128 BC-11). A result of a followed item, a promised
// piece of work that reached production: core records each as a `message_in` of its own with no
// `deliveredAt`, to be handed to the room's session. A voiced room has none, so the note waited for a turn
// that never came and `turn-retry.ts:dropHeldTooLong` dropped it two hours later: sidpeak's member was
// never told her work was live. Here the same row gets the `voiced` block a member's message gets, so the
// one owed read (`master-voice-owed.ts:roomMessagesOwed`) lists it until a post answers its thread, and the
// masters are woken the way a member's message wakes them. Core writes no words for the master.

import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { masterVoiceOf, wakeMasters } from './master-voice.js';
import { type VoicedReach, voicedBlockOf } from './master-voice-reach.js';
import type { RoomRow } from './store.js';
import { answersThread } from './thread-answer.js';

/**
 * What the age bound wrote on a message it dropped (`delivery.ts:dropWaitingBefore`, text from
 * `turn-retry.ts:HELD_TOO_LONG`): `output.dropped.why`. Before ISS-1885 it dropped a voiced room's core
 * facts too, stamping them delivered, so a carry that reads only undelivered rows never owed them.
 */
const droppedByAgeBound = sql`${supportActions.output}->'dropped'->>'why' LIKE 'it waited more than % with no turn answering it'`;

/** Whether a post answered `thread` of the chat room after `since`, on any record of the room. */
async function answeredSince(roomId: string, thread: string, since: Date): Promise<boolean> {
  const [rid] = await db
    .select({ rid: supportRooms.rid })
    .from(supportRooms)
    .where(eq(supportRooms.id, roomId));
  if (!rid) return false;
  const [hit] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid.rid),
        eq(supportActions.thread, thread),
        gt(supportActions.createdAt, since),
        answersThread,
      ),
    )
    .limit(1);
  return Boolean(hit);
}

/**
 * The facts an earlier drop closed, owed to the master of every voiced room that holds one: the boot
 * backfill's pass (`boot-backfills.ts`, it reads domain code, which a migration may not). Idempotent
 * with no marker: a carried note carries its `voiced` block, so a second run finds nothing, and a room
 * not yet voiced is found again by the boot that follows its conversion. Answers the ids carried.
 */
export async function carryDroppedNotesToMasters(now: Date = new Date()): Promise<string[]> {
  const rooms = await db
    .selectDistinct({ roomId: supportActions.roomId })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
        droppedByAgeBound,
        sql`${supportActions.output}->'voiced' IS NULL`,
      ),
    );
  const carried: string[] = [];
  for (const { roomId } of rooms) {
    const [room] = await db.select().from(supportRooms).where(eq(supportRooms.id, roomId));
    if (room) carried.push(...(await carryCoreNotesToMasters(room as RoomRow, now)));
  }
  return carried;
}

/**
 * Hands every fact core recorded for `room` and no turn took to the master it belongs to, and wakes it.
 * Answers the ids carried; none where the room is not voiced (its session takes them). Run again, it finds
 * nothing: a carried note is marked delivered, and what it carried stays on the owed list until answered.
 */
export async function carryCoreNotesToMasters(
  room: RoomRow,
  now: Date = new Date(),
): Promise<string[]> {
  if (!(await masterVoiceOf(room))) return [];
  const waiting = await db
    .select({
      id: supportActions.id,
      thread: supportActions.thread,
      note: sql<string | null>`${supportActions.input}->>'note'`,
      createdAt: supportActions.createdAt,
      droppedAt: sql<string | null>`${supportActions.output}->'dropped'->>'at'`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
        or(isNull(supportActions.deliveredAt), droppedByAgeBound),
        // a note is carried once: the block a carry writes is what says it was
        sql`${supportActions.output}->'voiced' IS NULL`,
      ),
    );
  const carried: string[] = [];
  for (const n of waiting) {
    if (!n.note) continue;
    if (n.droppedAt && (await answeredSince(room.id, n.thread, n.createdAt))) continue;
    const block = await voicedBlockOf(room, { thread: n.thread, text: n.note, before: now });
    // another record of the room carrying the wait still leaves this note with this record's project:
    // it was recorded here, so it is never owed to nobody
    const reach: VoicedReach =
      block && block.projects.length > 0 ? block : { projects: [room.projectId], basis: 'only' };
    await db.transaction(async (tx) => {
      const [done] = await tx
        .update(supportActions)
        .set({
          deliveredAt: now,
          output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || ${JSON.stringify({ voiced: reach })}::jsonb`,
        })
        .where(
          and(
            eq(supportActions.id, n.id),
            sql`${supportActions.output}->'voiced' IS NULL`,
            or(isNull(supportActions.deliveredAt), droppedByAgeBound),
          ),
        )
        .returning({ id: supportActions.id });
      if (!done) return;
      carried.push(done.id);
      await wakeMasters(tx, reach.projects, done.id);
    });
  }
  return carried;
}
