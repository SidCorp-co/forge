// What a project's master has heard in the rooms it voices and not yet answered (ISS-1885, REQ-128): each
// member message core chose it for (`output.voiced.projects` on the message's own row, written with the
// message) whose thread has no answer since. A backlog read, not an ownership record: a message is owed to the master
// of the project it belongs to (`master-voice-reach.ts`), or to the room's clarifier where none shows. One definition of
// "answered" with the rest of support (`thread-answer.ts`), so a report's post answers nobody here
// either. Core composes no answer: it lists what waits.

import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { personsOpenQuestions } from './master-voice-person.js';
import type { VoicedBasis } from './master-voice-reach.js';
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
  /** Why this master was chosen for it (`master-voice-reach.ts`); absent on a row recorded before the basis was kept. */
  basis?: VoicedBasis;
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
      actorKey: supportActions.actorKey,
      actorLabel: supportActions.actorLabel,
      input: supportActions.input,
      basis: sql<VoicedBasis | null>`${supportActions.output}->'voiced'->>'basis'`,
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
      rid: supportRooms.rid,
      thread: supportActions.thread,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        // an answer stored on any record of the chat room answers it: a room several projects bind has one each
        inArray(supportRooms.rid, [...new Set(rows.map((r) => r.rid))]),
        gt(supportActions.createdAt, rows[0]?.createdAt as Date),
        answersThread,
      ),
    );
  const unanswered = rows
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
        ...(r.basis ? { basis: r.basis } : {}),
        createdAt: r.createdAt,
        answered: answers.some(
          (a) => a.rid === r.rid && a.thread === r.thread && a.at > r.createdAt,
        ),
        sinceMs: Math.max(0, now.getTime() - r.createdAt.getTime()),
      };
    })
    .filter((m) => !m.answered);
  // and only a person's open question: a bot's post, a machine notice and a message with a later post
  // in its thread, on any record of the chat room, are no master's wait, whoever recorded a block on it
  // (`master-voice-person.ts`); read here so it holds for rows recorded live as for those a sweep carried
  const keep = new Set<string>();
  for (const rid of new Set(unanswered.map((m) => m.rid))) {
    const ofRid = rows.filter((r) => r.rid === rid);
    for (const id of await personsOpenQuestions(rid, ofRid)) keep.add(id);
  }
  return unanswered.filter((m) => keep.has(m.id));
}
