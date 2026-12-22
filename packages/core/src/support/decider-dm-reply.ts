// The decider's direct reply to their question is recorded as their message in its thread (ISS-1978).

import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { openQuestionsOfDm } from '../questions/index.js';
import { deliverWaiting } from './dispatch.js';
import { chatIdsOf } from './product-decider-delivery.js';
import { agentRoomOf } from './question-task.js';
import { insertAction } from './store.js';
import { roomAuth } from './thread.js';

export interface DirectMessage {
  id: string;
  rid: string;
  text: string;
  userId: string;
  username?: string | undefined;
  displayName?: string | undefined;
  ts?: string | undefined;
}

async function handedThread(roomId: string, questionId: string): Promise<string | null> {
  const [row] = await db
    .select({ thread: supportActions.thread })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
        sql`${supportActions.input}->>'forgeQuestion' = ${questionId}`,
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return row?.thread ?? null;
}

export async function takeDeciderDmReply(m: DirectMessage): Promise<boolean> {
  const open = await openQuestionsOfDm(m.rid);
  for (const q of open) {
    const room = await agentRoomOf(q.projectId);
    if (!room) {
      logger.warn(
        { rid: m.rid, questionId: q.id },
        'support: a direct reply to a product question has no channel agent to give it to',
      );
      continue;
    }
    const { namespace } = await roomAuth(room);
    if (!(await chatIdsOf(q.askedOf, q.projectId, namespace)).includes(m.userId)) {
      logger.warn(
        { rid: m.rid, questionId: q.id, author: m.userId },
        'support: a direct message in a product question’s room is not from the person it is asked of; not taken as the answer',
      );
      continue;
    }
    const thread = await handedThread(room.id, q.id);
    if (!thread) {
      logger.warn(
        { rid: m.rid, questionId: q.id },
        'support: a product question was never given to the channel agent; its direct reply is not taken',
      );
      continue;
    }
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: null,
      thread,
      kind: 'message_in',
      actorKind: 'member',
      actorKey: m.userId,
      actorLabel: m.username ?? null,
      input: {
        text: m.text,
        ...(m.ts ? { ts: m.ts } : {}),
        ...(m.displayName ? { displayName: m.displayName } : {}),
        direct: true,
      },
      externalId: m.id,
    });
    await deliverWaiting(room.id).catch((err) =>
      logger.error(
        { err, roomId: room.id, thread },
        'support: a direct reply was not delivered to the agent',
      ),
    );
    return true;
  }
  return false;
}
