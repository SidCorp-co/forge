// One Forge question is put to the owner once (ISS-1347, FB-768, FB-786, FB-796): a question the
// agent asked with `ask_owner` is also listed on his Needs you, and the owner of one epod said four
// asks for two decisions were "making him say ok" over and over. A second ask of an open question,
// from any thread, is refused naming the first, which his answer there still settles. An ask his
// answer settled, or whose question is answered or gone, holds nothing back.

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';
import { supportActions } from '../db/schema-support.js';
import { no, type Outcome } from './outcome.js';
import type { RoomRow } from './store.js';

const ASK = 'ask_owner';
const OWNER_ANSWER = 'owner_answer';

/** The first ask of `questionId` this room put to the owner that still waits on him, or null. */
async function firstOpenRaise(
  room: RoomRow,
  questionId: string,
): Promise<{ thread: string; messageId: string | null; at: Date; kept: boolean } | null> {
  const [q] = await db
    .select({ status: agentQuestions.status })
    .from(agentQuestions)
    .where(eq(agentQuestions.id, questionId))
    .limit(1);
  if (q?.status !== 'open') return null;
  const raises = await db
    .select()
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'routed'),
        eq(supportActions.tool, ASK),
        sql`${supportActions.input} ->> 'questionId' = ${questionId}`,
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  if (raises.length === 0) return null;
  const answered = await db
    .select({ input: supportActions.input })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'routed'),
        inArray(supportActions.tool, [OWNER_ANSWER]),
      ),
    );
  const settled = new Set(answered.map((r) => (r.input as { ask?: string } | null)?.ask));
  // his answer kept while his account is no Forge account (ISS-976) is his answer: never ask again
  const [kept] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'answer_kept'),
        isNull(supportActions.output),
        sql`${supportActions.input} ->> 'questionId' = ${questionId}`,
      ),
    )
    .limit(1);
  const first = raises.find((r) => kept || !settled.has(r.id));
  if (!first) return null;
  const messageId = (first.output as { messageId?: string | null } | null)?.messageId ?? null;
  return { thread: first.thread, messageId, at: first.createdAt, kept: Boolean(kept) };
}

/**
 * Refused by name, `SUPPORT_OWNER_ALREADY_ASKED`, where `questionId` was already put to the owner and still waits on
 * him: names the first raise and says to close this thread with silence. Null where it may be raised.
 */
export async function secondRaise<T>(
  room: RoomRow,
  questionId: string,
  thread: string,
): Promise<Outcome<T> | null> {
  const first = await firstOpenRaise(room, questionId);
  if (!first) return null;
  const line = first.messageId ? `, its line ${first.messageId}` : '';
  const waits = first.kept
    ? 'his answer to it is kept and waits on an admin naming his account; it is recorded as his then'
    : 'his answer there reaches you and settles it';
  return no(
    'SUPPORT_OWNER_ALREADY_ASKED',
    '/thread',
    `Forge question ${questionId} was already put to the owner in the technical channel, from thread ${first.thread}${line}, at ${first.at.toISOString()}; it is put to him once, and ${waits}. Close ${thread} with support.silent { thread: "${thread}", reason } and tell him nothing again. Nothing was posted.`,
  );
}
