// What core recorded for a thread of a room its project's master voices, carried to that master instead of
// to a room session that does not exist (ISS-1885, REQ-128 BC-11). A result of a followed item, a promised
// piece of work that reached production: core records each as a `message_in` of its own with no
// `deliveredAt`, to be handed to the room's session. A voiced room has none, so the note waited for a turn
// that never came and `turn-retry.ts:dropHeldTooLong` dropped it two hours later: sidpeak's member was
// never told her work was live. Here the same row gets the `voiced` block a member's message gets, so the
// one owed read (`master-voice-owed.ts:roomMessagesOwed`) lists it until a post answers its thread, and the
// masters are woken the way a member's message wakes them. Core writes no words for the master.

import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { cases } from '../db/schema-cases.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { masterVoiceOf, wakeMasters } from './master-voice.js';
import {
  asksNothing,
  CARRIED_NOTE_BOUND_MS,
  ofResolvedCase,
  ofSettledQuestion,
} from './master-voice-owed.js';
import { chosenReachOf, type VoicedReach } from './master-voice-reach.js';
import type { RoomRow } from './store.js';
import { closesCarriedNote } from './thread-answer.js';

/**
 * What the age bound wrote on a message it dropped (`delivery.ts:dropWaitingBefore`, text from
 * `turn-retry.ts:HELD_TOO_LONG`): `output.dropped.why`. Before ISS-1885 it dropped a voiced room's core
 * facts too, stamping them delivered, so a carry that reads only undelivered rows never owed them.
 */
const droppedByAgeBound = sql`${supportActions.output}->'dropped'->>'why' LIKE 'it waited more than % with no turn answering it'`;

/**
 * Tools whose fact is recorded for one project, `input.for` where it is not the room record's own (FB-1633):
 * `OWNER_WAIT_TOOL`, `STALE_NOTES_TOOL`, `UNANSWERED_ASKS_TOOL`, spelled here since their modules import this one.
 */
const PROJECT_FACT_TOOLS = ['owner_wait_surface', 'stale_notes_escalation', 'unanswered_asks_escalation'];

/** The project a core fact records, read from the fact itself; null where it names none and its words decide. */
const noticeProject = sql<string | null>`COALESCE(
  ${supportActions.input}->'askedBy'->>'projectId',
  ${supportActions.input}->'ownerNotice'->>'projectId',
  ${supportActions.input}->'reminder'->>'projectId',
  ${supportActions.input}->>'for',
  CASE WHEN ${supportActions.tool} IN (${sql.join(
    PROJECT_FACT_TOOLS.map((t) => sql`${t}`),
    sql`, `,
  )}) THEN ${supportActions.projectId}::text END,
  (SELECT min(p.id::text) FROM projects p
    WHERE ${supportActions.input}->>'check' = (${supportActions.input}->'ownerNotice'->>'kind') || '-' || p.slug
    HAVING count(*) = 1))`;

/**
 * Moves each fact still owed to a master other than the one of the project it records to that project's,
 * keeping its row and its age, and wakes that master alone. One its thread answered, or whose wait the
 * record settled, stays where it is: moving it would raise it again.
 */
export async function moveCheckNoticesToTheirProjects(): Promise<string[]> {
  const misplaced = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
        sql`${noticeProject} IS NOT NULL`,
        sql`jsonb_array_length(COALESCE(${supportActions.output}->'voiced'->'projects', '[]'::jsonb)) > 0`,
        sql`NOT (${supportActions.output}->'voiced'->'projects' @> jsonb_build_array(${noticeProject}))`,
        sql`NOT ${asksNothing}`,
        sql`NOT ${ofResolvedCase}`,
        sql`NOT ${ofSettledQuestion}`,
      ),
    );
  const ids: string[] = [];
  for (const n of misplaced) {
    if (!(await answeredSince(n.roomId, n.thread, n.createdAt))) ids.push(n.id);
  }
  if (ids.length === 0) return [];
  const moved = await db
    .update(supportActions)
    .set({
      output: sql`jsonb_set(${supportActions.output}, '{voiced}', (${supportActions.output}->'voiced') || jsonb_build_object('projects', jsonb_build_array(${noticeProject}), 'basis', 'named', 'movedFrom', ${supportActions.output}->'voiced'->'projects'))`,
    })
    .where(
      and(
        inArray(supportActions.id, ids),
        sql`NOT (${supportActions.output}->'voiced'->'projects' @> jsonb_build_array(${noticeProject}))`,
      ),
    )
    .returning({ id: supportActions.id, project: noticeProject });
  for (const m of moved) {
    if (m.project) await db.transaction((tx) => wakeMasters(tx, [m.project as string], m.id));
  }
  return moved.map((m) => m.id);
}

/** Whether anything closing a carried note (`closesCarriedNote`) came in `thread` of the chat room after `since`, on any record of the room. */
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
        closesCarriedNote,
      ),
    )
    .limit(1);
  return Boolean(hit);
}

async function caseResolved(caseId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(caseId)) return false;
  const [c] = await db.select({ state: cases.state }).from(cases).where(eq(cases.id, caseId));
  return c?.state === 'resolved';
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
      caseId: sql<string | null>`${supportActions.input}->>'case'`,
      noticeOf: noticeProject,
      asksNothing: sql<boolean>`${asksNothing}`,
      settledQuestion: sql<boolean>`${ofSettledQuestion}`,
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
  const stale = new Date(now.getTime() - CARRIED_NOTE_BOUND_MS);
  for (const n of waiting) {
    if (!n.note) continue;
    // a fact that asks nothing, or one of a case already resolved, owes no master a word (ISS-1965)
    if (n.asksNothing || n.settledQuestion || (n.caseId && (await caseResolved(n.caseId))))
      continue;
    // past the bound a note is the owner's, put to him by `master-voice-stale.ts`, never owed to a master
    if (n.createdAt < stale) continue;
    // answered by anything that closes a carried note, dropped or not (ISS-1965)
    if (await answeredSince(room.id, n.thread, n.createdAt)) continue;
    // chosen for the whole chat room: one master is owed it, not the master of every record holding a copy
    const chosen = n.noticeOf
      ? { projects: [n.noticeOf], basis: 'named' as const }
      : await chosenReachOf(room, { thread: n.thread, text: n.note, before: now });
    const reach: VoicedReach = (await siblingCarried(room, n))
      ? { projects: [], basis: chosen?.basis ?? 'only', notYours: true }
      : chosen && chosen.projects.length > 0
        ? chosen
        : { projects: [room.projectId], basis: 'only' };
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

/**
 * Whether another record of this chat room already carries a copy of the note (same thread, same words) to a
 * master: each room record holds its own copy of what core recorded for a check or a followed item, and
 * every copy owed to its own record's project was the same note owed to three masters (ISS-1965).
 */
async function siblingCarried(
  room: RoomRow,
  n: { id: string; thread: string; note: string | null },
) {
  const [hit] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, room.rid),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
        eq(supportActions.thread, n.thread),
        sql`${supportActions.input}->>'note' = ${n.note}`,
        sql`${supportActions.id} <> ${n.id}`,
        sql`jsonb_array_length(COALESCE(${supportActions.output}->'voiced'->'projects', '[]'::jsonb)) > 0`,
      ),
    )
    .limit(1);
  return Boolean(hit);
}
