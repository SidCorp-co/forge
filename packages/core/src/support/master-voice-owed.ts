// What a project's master has heard in the rooms it voices and not yet answered (ISS-1885, REQ-128): each
// member message core woke it for (`output.voiced.projects` on the message's own row, written with the
// message) whose thread has no answer since. A backlog read, not an ownership record: every master
// woken for a message sees it, and who answers first is the masters' convention. One definition of
// "answered" with the rest of support (`thread-answer.ts`), so a report's post answers nobody here
// either. Core composes no answer: it lists what waits.

import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { answersThread } from './thread-answer.js';

/** A message older than this is no one's wait any more. */
const STALE_AFTER_MS = 3 * 24 * 60 * 60_000;

export interface HeardMessage {
  /** The `message_in` row. */
  id: string;
  rid: string;
  thread: string;
  /** The chat message id; for an edit, the message it corrects. */
  messageId: string | null;
  author: string | null;
  text: string;
  /** True where this line is a later version of a message already recorded. */
  edit: boolean;
  createdAt: Date;
  answered: boolean;
}

/** Messages the master of `projectId` was woken for whose thread nothing has answered since, oldest first. */
export async function roomMessagesOwed(
  projectId: string,
  now: Date = new Date(),
): Promise<(HeardMessage & { sinceMs: number })[]> {
  const rows = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      externalId: supportActions.externalId,
      actorLabel: supportActions.actorLabel,
      input: supportActions.input,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        sql`${supportActions.output}->'voiced'->'projects' @> to_jsonb(${projectId}::text)`,
        gt(supportActions.createdAt, new Date(now.getTime() - STALE_AFTER_MS)),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  if (rows.length === 0) return [];
  const answers = await db
    .select({
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, [...new Set(rows.map((r) => r.roomId))]),
        gt(supportActions.createdAt, rows[0]?.createdAt as Date),
        answersThread,
      ),
    );
  return rows
    .map((r) => {
      const input = r.input as { text?: unknown; editOf?: unknown } | null;
      return {
        id: r.id,
        rid: r.rid,
        thread: r.thread,
        messageId: typeof input?.editOf === 'string' ? input.editOf : r.externalId,
        author: r.actorLabel,
        text: String(input?.text ?? ''),
        edit: typeof input?.editOf === 'string',
        createdAt: r.createdAt,
        answered: answers.some(
          (a) => a.roomId === r.roomId && a.thread === r.thread && a.at > r.createdAt,
        ),
        sinceMs: Math.max(0, now.getTime() - r.createdAt.getTime()),
      };
    })
    .filter((m) => !m.answered);
}
