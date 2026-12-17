// A member message the room's old bot never answered, carried to the master when the room converts
// (ISS-1885, REQ-128 BC-14). A message is owed to a voiced room's master by the `output.voiced` block its
// own row carries, written as the message arrives (`inbound.ts:recordInbound`); one recorded before the
// binding converted carries none, so the master heard nothing of it. This writes the same block on those
// rows and wakes the masters the same way (`master-voice.ts:wakeMasters`), so the one owed read
// (`master-voice-owed.ts:roomMessagesOwed`) lists them: no second path.
//
// What is carried is a PERSON's open question (`master-voice-person.ts`): not a bot's post or a machine notice,
// not a message addressed to someone else, and with no later post by anyone in its thread, on any record of
// the chat room; and the message was not dropped. Rows the first sweep marked that fail the same test are
// taken back (`retractBacklogBlocks`). The look-back is capped at three days, the age past which
// `roomMessagesOwed` stops listing a message anyway. Run twice, the second finds every message already carrying
// its block and adds nothing.

import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { integrationBindings } from '../db/schema-project-config.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { masterVoiceOf, wakeMasters } from './master-voice.js';
import { personsOpenQuestions } from './master-voice-person.js';
import { voicedBlockOf } from './master-voice-reach.js';
import { type RoomRow, roomById } from './store.js';

/** How far back an unanswered message is carried: the age `master-voice-owed.ts` stops listing at. */
export const BACKLOG_LOOKBACK_MS = 3 * 24 * 60 * 60_000;

/** Makes each unanswered member message of a voiced room owed to its masters; returns the message rows it carried. */
export async function carryRoomBacklogToMasters(
  room: Pick<RoomRow, 'id' | 'bindingId' | 'projectId'>,
  now: Date = new Date(),
): Promise<string[]> {
  const voice = await masterVoiceOf(room);
  if (!voice) return [];
  const [{ rid } = { rid: '' }] = await db
    .select({ rid: supportRooms.rid })
    .from(supportRooms)
    .where(eq(supportRooms.id, room.id));
  const heard = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      actorKey: supportActions.actorKey,
      externalId: supportActions.externalId,
      input: supportActions.input,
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
  // a person's message with nothing posted after it, on any record of the chat room (`master-voice-person.ts`)
  const open = await personsOpenQuestions(rid, heard);
  const owed = heard.filter((m) => open.has(m.id));
  if (owed.length === 0) return [];
  // each message gets the block the live path would have written on this record (`master-voice-reach.ts`)
  const record = await roomById(room.id);
  if (!record) return [];
  const reached = new Map<string, NonNullable<Awaited<ReturnType<typeof voicedBlockOf>>>>();
  for (const m of owed) {
    const block = await voicedBlockOf(record, {
      thread: m.thread,
      text: m.text ?? '',
      before: m.createdAt,
    });
    if (block) reached.set(m.id, block);
  }
  return db.transaction(async (tx) => {
    const carriedIds: string[] = [];
    for (const m of owed) {
      const reach = reached.get(m.id);
      if (!reach) continue;
      const [carried] = await tx
        .update(supportActions)
        .set({
          output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || ${JSON.stringify({ voiced: { ...reach, backlog: true } })}::jsonb`,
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
  // the first sweep's rows that no person waits on are taken back before the rest is carried
  await retractBacklogBlocks();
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

/** A block with no mark and no basis counts as the backlog's only if it was handed to the old session this long after it was recorded. */
const LEGACY_PROXY_MS = 2_000;

/**
 * Takes back, from the rooms the backlog swept before it asked "a person's, unanswered" (the first
 * sweep carried a bot's post, a machine notice and an answered ask), the `voiced` block it wrote on a
 * message that fails the same test. A block a live message got is kept: one the backlog wrote carries
 * `backlog`, and one written before the mark existed has no `basis` and was handed to the old session
 * seconds after it was recorded, where a live one is delivered as it is recorded. Idempotent: a second
 * run finds nothing. Returns the rows it cleared.
 */
export async function retractBacklogBlocks(now: Date = new Date()): Promise<number> {
  const voiced = await db
    .select({ id: supportRooms.id, rid: supportRooms.rid })
    .from(supportRooms)
    .innerJoin(integrationBindings, eq(integrationBindings.id, supportRooms.bindingId))
    .where(
      and(eq(integrationBindings.active, true), sql`${integrationBindings.config} ? 'masterVoice'`),
    );
  let cleared = 0;
  for (const rid of new Set(voiced.map((v) => v.rid))) {
    const roomIds = voiced.filter((v) => v.rid === rid).map((v) => v.id);
    const swept = await db
      .select({
        id: supportActions.id,
        roomId: supportActions.roomId,
        thread: supportActions.thread,
        actorKey: supportActions.actorKey,
        externalId: supportActions.externalId,
        input: supportActions.input,
        createdAt: supportActions.createdAt,
      })
      .from(supportActions)
      .where(
        and(
          inArray(supportActions.roomId, roomIds),
          eq(supportActions.kind, 'message_in'),
          eq(supportActions.actorKind, 'member'),
          gt(supportActions.createdAt, new Date(now.getTime() - BACKLOG_LOOKBACK_MS)),
          sql`${supportActions.output} ? 'voiced'`,
          sql`(${supportActions.output}->'voiced'->>'backlog' = 'true'
            OR (${supportActions.output}->'voiced'->>'basis' IS NULL
              AND (${supportActions.deliveredAt} IS NULL
                OR ${supportActions.deliveredAt} > ${supportActions.createdAt} + ${`${LEGACY_PROXY_MS} milliseconds`}::interval)))`,
        ),
      );
    if (swept.length === 0) continue;
    const open = await personsOpenQuestions(rid, swept);
    const failing = swept.filter((m) => !open.has(m.id)).map((m) => m.id);
    if (failing.length === 0) continue;
    const done = await db
      .update(supportActions)
      .set({ output: sql`${supportActions.output} - 'voiced'` })
      .where(inArray(supportActions.id, failing))
      .returning({ id: supportActions.id });
    cleared += done.length;
  }
  return cleared;
}
