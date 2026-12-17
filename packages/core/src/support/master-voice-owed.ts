// What a project's master owes the people of the rooms it voices (ISS-1885, REQ-128 revision 2): each
// message core named it the owner of (`master-voice.ts`, written on the message's own row) whose thread
// has no answer since. One definition of "answered" with the rest of support (`thread-answer.ts`), so a
// report's post answers nobody here either. Core composes no answer: it lists what waits.

import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { answersThread } from './thread-answer.js';

/** A message older than this is no one's wait any more. */
const STALE_AFTER_MS = 3 * 24 * 60 * 60_000;

export interface OwnedMessage {
  /** The `message_in` row. */
  id: string;
  roomId: string;
  rid: string;
  thread: string;
  /** The chat message id. */
  messageId: string | null;
  author: string | null;
  text: string;
  /** Whose master owns it, as core wrote it. */
  owner: { project: string; projectId: string; rule: string; chooser?: true };
  createdAt: Date;
  answered: boolean;
}

type OwnedRow = {
  id: string;
  roomId: string;
  rid: string;
  thread: string;
  externalId: string | null;
  actorLabel: string | null;
  input: unknown;
  output: unknown;
  createdAt: Date;
};

async function withAnswers(rows: OwnedRow[]): Promise<OwnedMessage[]> {
  if (rows.length === 0) return [];
  const rooms = [...new Set(rows.map((r) => r.roomId))];
  const since = rows.reduce(
    (a, r) => (r.createdAt < a ? r.createdAt : a),
    rows[0]?.createdAt as Date,
  );
  const answers = await db
    .select({
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, rooms),
        gt(supportActions.createdAt, since),
        answersThread,
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    roomId: r.roomId,
    rid: r.rid,
    thread: r.thread,
    messageId: r.externalId,
    author: r.actorLabel,
    text: String((r.input as { text?: unknown } | null)?.text ?? ''),
    owner: (r.output as { owner: OwnedMessage['owner'] }).owner,
    createdAt: r.createdAt,
    answered: answers.some(
      (a) => a.roomId === r.roomId && a.thread === r.thread && a.at > r.createdAt,
    ),
  }));
}

const selectOwned = () =>
  db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      externalId: supportActions.externalId,
      actorLabel: supportActions.actorLabel,
      input: supportActions.input,
      output: supportActions.output,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId));

/** Messages the master of `projectId` owns whose thread nothing has answered since, oldest first. */
export async function roomMessagesOwed(
  projectId: string,
  now: Date = new Date(),
): Promise<(OwnedMessage & { sinceMs: number })[]> {
  const rows = await selectOwned()
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        sql`${supportActions.output}->'owner'->>'projectId' = ${projectId}`,
        gt(supportActions.createdAt, new Date(now.getTime() - STALE_AFTER_MS)),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  return (await withAnswers(rows))
    .filter((m) => !m.answered)
    .map((m) => ({ ...m, sinceMs: Math.max(0, now.getTime() - m.createdAt.getTime()) }));
}

/** Every owned message of one thread, oldest first, each with whether an answer stands after it. */
export async function ownedInThread(roomId: string, thread: string): Promise<OwnedMessage[]> {
  const rows = await selectOwned()
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        sql`${supportActions.output}->'owner' IS NOT NULL`,
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  return withAnswers(rows);
}
