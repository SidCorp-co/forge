// What a master promised a room, kept as data (ISS-1885, REQ-128, roto 2026-12-18): "I will ask you X" in
// prose was owed to nobody and was asked eleven hours late. A post naming `promise` has core store one owed
// item of its thread BEFORE the words go out (a `routed` row under the tool `master_promise`, so no new
// storage), and only a later delivered post naming it in `closes` settles it. It reaches the master's pass
// once its time is out (`masters/owed-room-asks.ts`). Core writes none of the words.

import type { SupportMasterPostRequest } from '@forge/contracts/support-channel';
import { and, asc, eq, isNotNull, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { no, type Outcome } from './outcome.js';
import { insertAction, type RoomRow, roomById } from './store.js';
import { projectOfThread } from './technical-channel.js';

/** The tool an owed promise is recorded under. */
export const PROMISE_TOOL = 'master_promise';
const POST_TOOL = 'master_post';
const DEFAULT_DUE_HOURS = 24;

/** A promise's open item as a master's pass reads it. */
export interface PromiseOwed {
  id: string;
  rid: string;
  thread: string;
  what: string;
  /** Milliseconds past its time. */
  sinceMs: number;
}

type Names = Pick<SupportMasterPostRequest, 'promise' | 'closes'>;

/** The refusal of a promise named where no master voices the room: nothing is recorded, nothing is posted. */
export const promiseNotVoicedRefusal = (input: Names): Outcome<never> | null =>
  input.promise || input.closes
    ? no(
        'SUPPORT_PROMISE_NOT_VOICED',
        input.promise ? '/promise' : '/closes',
        'a promise is recorded only in a thread of a room its project master voices (binding `masterVoice`); in any other room the post says what it says and owes nothing. Nothing was posted.',
      )
    : null;

export const askNotInVoicedThreadRefusal = (
  input: Pick<SupportMasterPostRequest, 'ask'>,
): Outcome<never> | null =>
  input.ask
    ? no(
        'SUPPORT_ASK_NOT_VOICED',
        '/ask',
        'an ask reserves its slot in a thread of a voiced room (binding `masterVoice`): name that `thread`, or post without `ask`. Nothing was posted.',
      )
    : null;

// Charged to the master's project (`input.for`), not the record's project it was posted through (ISS-2207).
const chargedTo = (projectId: string) =>
  sql`COALESCE(${supportActions.input}->>'for', ${supportActions.projectId}::text) = ${projectId}`;

/** Whether a delivered post already closed the promise `id`. */
async function closedBy(id: string): Promise<boolean> {
  const [row] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.tool, POST_TOOL),
        isNotNull(supportActions.externalId),
        sql`${supportActions.input}->>'closes' = ${id}`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * The project a promise is charged to: the master that made it (`input.for`); for one recorded before that field,
 * the project whose thread it was made in (`technical-channel.ts:projectOfThread`), else the room's project.
 */
async function promiseOwnerOf(row: {
  roomId: string;
  thread: string | null;
  projectId: string;
  input: unknown;
}): Promise<string> {
  const charged = (row.input as { for?: unknown } | null)?.for;
  if (typeof charged === 'string') return charged;
  const room = await roomById(row.roomId);
  return room ? projectOfThread(room, row.thread ?? '') : row.projectId;
}

/** The refusal for a `closes` that names no open promise of this thread of this project, else null. */
export async function closesRefusal(
  room: RoomRow,
  thread: string,
  closes: string | undefined,
  projectId: string = room.projectId,
): Promise<Outcome<never> | null> {
  if (!closes) return null;
  const [row] = await db
    .select({
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      projectId: supportActions.projectId,
      input: supportActions.input,
    })
    .from(supportActions)
    .where(and(eq(supportActions.id, closes), eq(supportActions.tool, PROMISE_TOOL)))
    .limit(1);
  // a promise recorded before the owner field is closable by the master whose thread it was made in (ISS-2207 c5)
  if (
    !row ||
    row.roomId !== room.id ||
    row.thread !== thread ||
    (await promiseOwnerOf(row)) !== projectId
  ) {
    return no(
      'SUPPORT_PROMISE_UNKNOWN',
      '/closes',
      `${closes} is no promise recorded in thread ${thread} of room ${room.rid}: name the id the post that made it answered, or the owed line listed. Nothing was posted.`,
    );
  }
  if (await closedBy(closes)) {
    return no(
      'SUPPORT_PROMISE_CLOSED',
      '/closes',
      `promise ${closes} was already closed by a delivered post. Nothing was posted.`,
    );
  }
  return null;
}

/** Records the promise before the words go out; the id is what a later post names in `closes`. */
export async function recordPromise(
  room: RoomRow,
  thread: string,
  by: string,
  promise: NonNullable<SupportMasterPostRequest['promise']>,
  now: Date = new Date(),
  projectId: string = room.projectId,
): Promise<string> {
  const dueAt = new Date(now.getTime() + (promise.dueInHours ?? DEFAULT_DUE_HOURS) * 3_600_000);
  const row = await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread,
    kind: 'routed',
    actorKind: 'session',
    tool: PROMISE_TOOL,
    input: {
      what: promise.what,
      by,
      voice: 'master',
      dueAt: dueAt.toISOString(),
      ...(projectId === room.projectId ? {} : { for: projectId }),
    },
  });
  if (!row) throw new Error(`the promise in thread ${thread} of room ${room.rid} was not recorded`);
  return row.id;
}

/** Takes back a promise whose post failed: nothing was said, so nothing is owed. */
export async function forgetPromise(id: string): Promise<void> {
  await db
    .delete(supportActions)
    .where(and(eq(supportActions.id, id), eq(supportActions.tool, PROMISE_TOOL)));
}

/**
 * The promises of `projectId`'s master whose time is out and that no delivered post has closed, oldest first. A
 * promise records the project of the master that made it (`input.for`); one recorded before that field carries none
 * and was filed under the project that holds the room, so its owner is read from the thread it was made in: the
 * project whose recorded thread it is in a shared operations room (`technical-channel.ts:projectOfThread`), else the
 * room's project (ISS-2207 criterion 5).
 */
export async function roomPromisesOwed(
  projectId: string,
  now: Date = new Date(),
): Promise<PromiseOwed[]> {
  const rows = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      input: supportActions.input,
      charged: sql<boolean>`${supportActions.input}->>'for' IS NOT NULL`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        or(
          chargedTo(projectId),
          and(
            sql`${supportActions.input}->>'for' IS NULL`,
            sql`${supportRooms.kind} = 'operations' AND ${supportRooms.scope} = 'forge'`,
          ),
        ),
        eq(supportActions.tool, PROMISE_TOOL),
        sql`(${supportActions.input}->>'dueAt')::timestamptz <= ${now.toISOString()}::timestamptz`,
        sql`NOT EXISTS (SELECT 1 FROM support_actions c WHERE c.tool = ${POST_TOOL}
              AND c.external_id IS NOT NULL AND c.input->>'closes' = ${supportActions.id}::text)`,
      ),
    )
    .orderBy(asc(sql`${supportActions.input}->>'dueAt'`));
  const owners = new Map<string, string>();
  const mine: typeof rows = [];
  for (const r of rows) {
    if (r.charged) {
      mine.push(r);
      continue;
    }
    const at = `${r.roomId}\u0000${r.thread ?? ''}`;
    if (!owners.has(at)) {
      const room = await roomById(r.roomId);
      owners.set(at, room ? await projectOfThread(room, r.thread ?? '') : '');
    }
    if (owners.get(at) === projectId) mine.push(r);
  }
  return mine.map((r) => {
    const input = r.input as { what?: unknown; dueAt?: unknown };
    return {
      id: r.id,
      rid: r.rid,
      thread: r.thread ?? '',
      what: String(input.what ?? ''),
      sinceMs: Math.max(0, now.getTime() - new Date(String(input.dueAt)).getTime()),
    };
  });
}
