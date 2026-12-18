// What core recorded for a thread of a room its project's master voices, carried to that master instead of
// to a room session that does not exist (ISS-1885, REQ-128 BC-11). A result of a followed item, a promised
// piece of work that reached production: core records each as a `message_in` of its own with no
// `deliveredAt`, to be handed to the room's session. A voiced room has none, so the note waited for a turn
// that never came and `turn-retry.ts:dropHeldTooLong` dropped it two hours later: sidpeak's member was
// never told her work was live. Here the same row gets the `voiced` block a member's message gets, so the
// one owed read (`master-voice-owed.ts:roomMessagesOwed`) lists it until a post answers its thread, and the
// masters are woken the way a member's message wakes them. Core writes no words for the master.

import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { masterVoiceOf, wakeMasters } from './master-voice.js';
import { type VoicedReach, voicedBlockOf } from './master-voice-reach.js';
import type { RoomRow } from './store.js';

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
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
        isNull(supportActions.deliveredAt),
      ),
    );
  const carried: string[] = [];
  for (const n of waiting) {
    if (!n.note) continue;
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
        .where(and(eq(supportActions.id, n.id), isNull(supportActions.deliveredAt)))
        .returning({ id: supportActions.id });
      if (!done) return;
      carried.push(done.id);
      await wakeMasters(tx, reach.projects, done.id);
    });
  }
  return carried;
}
