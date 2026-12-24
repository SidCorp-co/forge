// A member message the room's old bot never answered, carried to the master when the room converts
// (ISS-1885, REQ-128 BC-14). A message is owed to a voiced room's master by the `output.voiced` block its
// own row carries, written as the message arrives (`inbound.ts:recordInbound`); one recorded before the
// binding converted carries none, so the master heard nothing of it. This writes the same block on those
// rows and wakes the masters the same way (`master-voice.ts:wakeMasters`), so the one owed read
// (`master-voice-owed.ts:roomMessagesOwed`) lists them: no second path.
//
// Carried: a PERSON's message the receiver placed as a WAIT on a project (`tree-facts.ts`), that no master of
// that project has answered since in its thread, and that was not dropped. Idempotent.

import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { integrationBindings } from '../db/schema-project-config.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { masterVoiceOf, wakeMasters } from './master-voice.js';
import { personsOpenQuestions } from './master-voice-person.js';
import { placedVoicedBlockOf } from './master-voice-reach.js';
import { placedAsExchange } from './placed-exchange.js';
import { type RoomRow, roomById } from './store.js';
import { treeFactsOf } from './tree-facts.js';

/**
 * How far back an unanswered message is carried. Held at 24 hours because a boot backlog handed masters a
 * 2.5-day-old message and adminhub-api posted a late reply under the wrong name (ISS-1885, 19:41Z live harm):
 * a message older than a day has been answered or dropped by a person already, and a late master post is worse than none.
 */
export const BACKLOG_LOOKBACK_MS = 24 * 60 * 60_000;

/** Carries each placed, unanswered member message of a voiced room to its project's master (ISS-2207: a sweep that cannot decide by the facts carries nothing); returns the rows carried. */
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
      conversationId: supportActions.conversationId,
      input: supportActions.input,
      handedAt: sql<string | null>`${supportActions.output}->'receiver'->>'at'`,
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
        sql`NOT ${placedAsExchange}`,
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  if (heard.length === 0) return [];
  const record = await roomById(room.id);
  if (!record) return [];
  const facts = await treeFactsOf(
    heard.flatMap((m) =>
      m.conversationId && m.externalId
        ? [{ conversation: m.conversationId, external: m.externalId }]
        : [],
    ),
  );
  const reached = new Map<string, NonNullable<Awaited<ReturnType<typeof placedVoicedBlockOf>>>>();
  for (const m of heard) {
    const placedOn =
      m.conversationId && m.externalId
        ? (facts.get(`${m.conversationId}|${m.externalId}`)?.projects ?? [])
        : [];
    const block = await placedVoicedBlockOf(record, placedOn);
    if (block) reached.set(m.id, block);
  }
  const undecided = heard.length - reached.size;
  if (undecided > 0)
    logger.info(
      { roomId: room.id, undecided },
      'master voice: backlog messages whose placement names no project of this record were left uncarried',
    );
  const decided = heard
    .filter((m) => reached.has(m.id))
    .map((m) => ({
      ...m,
      handedAt:
        m.handedAt && !Number.isNaN(Date.parse(m.handedAt)) ? new Date(m.handedAt) : undefined,
      projects: reached.get(m.id)?.projects ?? [],
    }));
  if (decided.length === 0) return [];
  const open = await personsOpenQuestions(rid, decided);
  const owed = decided.filter((m) => open.has(m.id));
  if (owed.length === 0) return [];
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
        restored: sql<boolean>`COALESCE(${supportActions.output}->'voiced'->>'note', '') LIKE 'restored ISS-%'`,
      })
      .from(supportActions)
      .where(
        and(
          inArray(supportActions.roomId, roomIds),
          eq(supportActions.kind, 'message_in'),
          eq(supportActions.actorKind, 'member'),
          sql`${supportActions.output} ? 'voiced'`,
          sql`NOT (${supportActions.output}->'voiced' ? 'retracted')`,
          sql`jsonb_array_length(COALESCE(${supportActions.output}->'voiced'->'projects', '[]'::jsonb)) > 0`,
        ),
      );
    if (swept.length === 0) continue;
    // a row a migration restored owed (0804, 0808) is older than the window by design: the age rule never retracts it
    const backlogIds = new Set(swept.filter((m) => m.backlog && !m.restored).map((m) => m.id));
    const open = await personsOpenQuestions(rid, swept);
    // a backlog block on a row older than the window is taken back too, whatever the person test says
    const cutoff = now.getTime() - BACKLOG_LOOKBACK_MS;
    const failing = swept
      .filter((m) => !open.has(m.id) || (m.createdAt.getTime() < cutoff && backlogIds.has(m.id)))
      .map((m) => m.id);
    if (failing.length === 0) continue;
    const done = await db
      .update(supportActions)
      .set({
        output: sql`jsonb_set(${supportActions.output}, '{voiced,retracted}', ${JSON.stringify({
          issue: 'ISS-2207',
          reason:
            'not a person’s open question: a bot’s post, a machine notice, a message kept as context or one the room agent settled',
          at: now.toISOString(),
        })}::jsonb)`,
      })
      .where(inArray(supportActions.id, failing))
      .returning({ id: supportActions.id });
    cleared += done.length;
  }
  return cleared;
}
