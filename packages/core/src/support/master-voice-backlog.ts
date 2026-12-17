// A member message the room's old bot never answered, carried to the master when the room converts
// (ISS-1885, REQ-128 BC-14). A message is owed to a voiced room's master by the `output.voiced` block its
// own row carries, written as the message arrives (`inbound.ts:recordInbound`); one recorded before the
// binding converted carries none, so the master heard nothing of it. This writes the same block on those
// rows and wakes the masters the same way (`master-voice.ts:wakeMasters`), so the one owed read
// (`master-voice-owed.ts:roomMessagesOwed`) lists them: no second path.
//
// "Unanswered" is read from the record: no later row in the thread settles it (`thread-answer.ts:settlesThread`,
// the definition the room-session keeper shares: the bot's reply, a master's post, or the bot's stated silence),
// and the message was not dropped. The look-back is capped at three days, the age past which
// `roomMessagesOwed` stops listing a message anyway. Run twice, the second finds every message already carrying
// its block and adds nothing.

import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { integrationBindings } from '../db/schema-project-config.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { mastersOfVoicedRoom, masterVoiceOf, wakeMasters } from './master-voice.js';
import { reachOfMessage } from './master-voice-reach.js';
import type { RoomRow } from './store.js';
import { settlesThread } from './thread-answer.js';

/** How far back an unanswered message is carried: the age `master-voice-owed.ts` stops listing at. */
export const BACKLOG_LOOKBACK_MS = 3 * 24 * 60 * 60_000;

/** Makes each unanswered member message of a voiced room owed to its masters; returns the message rows it carried. */
export async function carryRoomBacklogToMasters(
  room: Pick<RoomRow, 'id' | 'bindingId' | 'projectId'>,
  now: Date = new Date(),
): Promise<string[]> {
  const voice = await masterVoiceOf(room);
  if (!voice) return [];
  const heard = await db
    .select({
      id: supportActions.id,
      thread: supportActions.thread,
      text: sql<string>`${supportActions.input}->>'text'`,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        gt(supportActions.createdAt, new Date(now.getTime() - BACKLOG_LOOKBACK_MS)),
        sql`NOT (COALESCE(${supportActions.output}, '{}'::jsonb) ? 'voiced')`,
        sql`NOT (COALESCE(${supportActions.output}, '{}'::jsonb) ? 'dropped')`,
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  if (heard.length === 0) return [];
  const settled = await db
    .select({ thread: supportActions.thread, at: supportActions.createdAt })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        gt(supportActions.createdAt, heard[0]?.createdAt as Date),
        settlesThread,
      ),
    );
  const owed = heard.filter(
    (m) => !settled.some((s) => s.thread === m.thread && s.at > m.createdAt),
  );
  if (owed.length === 0) return [];
  const candidates = await mastersOfVoicedRoom(room, voice);
  // each message reaches the masters the live path would have chosen for it (`master-voice-reach.ts`)
  const reached = new Map<string, Awaited<ReturnType<typeof reachOfMessage>>>();
  for (const m of owed) {
    reached.set(
      m.id,
      await reachOfMessage(room, candidates, {
        thread: m.thread,
        text: m.text ?? '',
        before: m.createdAt,
      }),
    );
  }
  return db.transaction(async (tx) => {
    const carriedIds: string[] = [];
    for (const m of owed) {
      const reach = reached.get(m.id);
      if (!reach) continue;
      const [carried] = await tx
        .update(supportActions)
        .set({
          output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || ${JSON.stringify({ voiced: reach })}::jsonb`,
        })
        .where(
          and(
            eq(supportActions.id, m.id),
            sql`NOT (COALESCE(${supportActions.output}, '{}'::jsonb) ? 'voiced')`,
          ),
        )
        .returning({ id: supportActions.id });
      if (!carried) continue;
      carriedIds.push(carried.id);
      // a wake only brings the masters' sweep sooner, what they owe is read from the rows
      await wakeMasters(tx, reach.projects, carried.id);
    }
    return carriedIds;
  });
}

/** Every voiced room's backlog, for the rooms converted before the conversion path carried it; a room that fails is named and the rest go on. */
export async function carryVoicedRoomBacklogs(): Promise<number> {
  const voiced = await db
    .select({
      id: supportRooms.id,
      bindingId: supportRooms.bindingId,
      projectId: supportRooms.projectId,
    })
    .from(supportRooms)
    .innerJoin(integrationBindings, eq(integrationBindings.id, supportRooms.bindingId))
    .where(
      and(eq(integrationBindings.active, true), sql`${integrationBindings.config} ? 'masterVoice'`),
    );
  let n = 0;
  for (const room of voiced) {
    try {
      n += (await carryRoomBacklogToMasters(room)).length;
    } catch (err) {
      logger.error(
        { err, roomId: room.id },
        'master voice: a room backlog was not carried to its master',
      );
    }
  }
  return n;
}
