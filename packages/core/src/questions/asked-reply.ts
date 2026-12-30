// ISS-2288 c138: the asked person is read from the post's tree ask or its mentions; with neither, any member's line counts.

import { and, asc, eq, gt, inArray, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationAsks } from '../db/schema-conversation-tree.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { supportActions, supportRooms } from '../db/schema-support.js';

const MASTER_POST = 'master_post';

export interface AskedReply {
  message: string;
  by: string | null;
}

async function askedPersonOf(messageId: string): Promise<{ keys: string[]; labels: string[] }> {
  const [post, asks] = await Promise.all([
    db
      .select({ input: supportActions.input })
      .from(supportActions)
      .where(and(eq(supportActions.tool, MASTER_POST), eq(supportActions.externalId, messageId)))
      .limit(1),
    db
      .select({ key: conversationAsks.personKey, label: conversationAsks.personLabel })
      .from(conversationAsks)
      .innerJoin(conversationMessages, eq(conversationMessages.id, conversationAsks.sentMessageId))
      .where(eq(conversationMessages.externalId, messageId)),
  ]);
  const text = (post[0]?.input as { text?: unknown } | null)?.text;
  const mentioned = typeof text === 'string' ? [...text.matchAll(/@([A-Za-z0-9._-]+)/g)] : [];
  return {
    keys: asks.flatMap((a) =>
      a.key.startsWith('ext:') ? [a.key.split(':').slice(2).join(':')] : [],
    ),
    labels: [
      ...asks.flatMap((a) => (a.label ? [a.label] : [])),
      ...mentioned.map((m) => m[1] as string).filter((n) => n !== 'all' && n !== 'here'),
    ],
  };
}

export async function askedReplyOf(ask: {
  rid: string;
  thread: string;
  at: Date;
  messageId: string;
}): Promise<AskedReply | null> {
  const person = await askedPersonOf(ask.messageId);
  const named = person.keys.length > 0 || person.labels.length > 0;
  const [reply] = await db
    .select({ message: supportActions.externalId, by: supportActions.actorLabel })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, ask.rid),
        eq(supportActions.thread, ask.thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        gt(supportActions.createdAt, ask.at),
        named
          ? or(
              person.keys.length > 0 ? inArray(supportActions.actorKey, person.keys) : undefined,
              person.labels.length > 0
                ? inArray(supportActions.actorLabel, person.labels)
                : undefined,
            )
          : undefined,
      ),
    )
    .orderBy(asc(supportActions.createdAt))
    .limit(1);
  return reply?.message ? { message: reply.message, by: reply.by } : null;
}
