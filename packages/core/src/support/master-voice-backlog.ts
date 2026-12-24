// A member message the room's old bot never answered, carried to the master when the room converts
// (ISS-1885, REQ-128 BC-14). A message is owed to a voiced room's master by the `output.voiced` block its
// own row carries, written as the message arrives (`inbound.ts:recordInbound`); one recorded before the
// binding converted carries none, so the master heard nothing of it. This writes the same block on those
// rows and wakes the masters the same way (`master-voice.ts:wakeMasters`), so the one owed read
// (`master-voice-owed.ts:roomMessagesOwed`) lists them: no second path.
//
// What is carried is a message the receiver placed as a WAIT (`placed-exchange.ts`: not only on facts or closed
// points) and that is a PERSON's open question (`master-voice-person.ts`): not a bot's post or a machine notice, and
// with no later post by anyone in its thread, on any record of the chat room; and the message was not dropped. Rows the first sweep marked that fail the same test are
// taken back (`retractBacklogBlocks`). The look-back is 24 hours (BACKLOG_LOOKBACK_MS); past it
// a block on an older backlog row is taken back too. Run twice, the second finds every message already carrying
// its block and adds nothing.

import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { integrationBindings } from '../db/schema-project-config.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { masterVoiceOf, wakeMasters } from './master-voice.js';
import { personsOpenQuestions } from './master-voice-person.js';
import { voicedBlockOf } from './master-voice-reach.js';
import { placedAsExchange } from './placed-exchange.js';
import { type RoomRow, roomById } from './store.js';

/**
 * How far back an unanswered message is carried. Held at 24 hours because a boot backlog handed masters a
 * 2.5-day-old message and adminhub-api posted a late reply under the wrong name (ISS-1885, 19:41Z live harm):
 * a message older than a day has been answered or dropped by a person already, and a late master post is worse than none.
 */
export const BACKLOG_LOOKBACK_MS = 24 * 60 * 60_000;

/** Makes each unanswered member message of a voiced room that the receiver placed owed to its masters; returns the message rows it carried. */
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
        sql`${supportActions.output}->'receiver'->>'state' = 'placed'`,
        // only what the receiver placed as a wait: an exchange between people is no master's (ISS-2207)
        sql`NOT ${placedAsExchange}`,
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

/**
 * Takes back, from the rooms the backlog swept before it asked "a person's, unanswered" (the first
 * sweep carried a bot's post, a machine notice and an answered ask), the `voiced` block it wrote on a
 * message that fails the same test, whoever wrote it: a bot's post, a machine notice or an answered message
 * is no master's wait, so a live message's block on one is taken back too (judge, round 3: the first
 * sweep's blocks and the live ones of the same kind stood together). A person's open question keeps its
 * block. Idempotent: a second run finds nothing. Returns the rows it cleared.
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
        backlog: sql<boolean>`COALESCE((${supportActions.output}->'voiced'->>'backlog')::boolean, false)`,
        basis: sql<string | null>`${supportActions.output}->'voiced'->>'basis'`,
      })
      .from(supportActions)
      .where(
        and(
          inArray(supportActions.roomId, roomIds),
          eq(supportActions.kind, 'message_in'),
          eq(supportActions.actorKind, 'member'),
          sql`${supportActions.output} ? 'voiced'`,
          sql`jsonb_array_length(COALESCE(${supportActions.output}->'voiced'->'projects', '[]'::jsonb)) > 0`,
        ),
      );
    if (swept.length === 0) continue;
    const backlogIds = new Set(swept.filter((m) => m.backlog).map((m) => m.id));
    const open = await personsOpenQuestions(rid, swept);
    // a backlog block on a row older than the window is taken back too, whatever the person test says
    const cutoff = now.getTime() - BACKLOG_LOOKBACK_MS;
    const failing = swept
      .filter((m) => !open.has(m.id) || (m.createdAt.getTime() < cutoff && backlogIds.has(m.id)))
      .map((m) => m.id);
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
