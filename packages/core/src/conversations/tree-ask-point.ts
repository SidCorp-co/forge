// What an ask naming no point resolves through: the person's outstanding asks in the room, or a new point.

import { TREE_ASK_OTHER_MATTER } from '@forge/contracts/conversation-tree';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { conversationAsks, conversationNodes } from '../db/schema-conversation-tree.js';
import { conversationMessages } from '../db/schema-conversations.js';
import type { Executor } from './db-executor.js';
import type { Channel } from './tree-shared.js';

export const when = (d: Date | null) => (d ? d.toISOString() : 'unknown time');

export function outstandingDetail(
  earlier: typeof conversationAsks.$inferSelect,
  label: string | null,
  conversationId: string,
  projectId: string,
): string {
  const here = earlier.conversationId === conversationId;
  const held = earlier.projectId === projectId ? 'in this project' : 'by another project';
  return `${label ?? 'this person'} holds an outstanding ask on "${earlier.subject}" ${held}: ask ${earlier.id}, ${earlier.state === 'sent' ? `sent at ${when(earlier.sentAt)}` : `reserved at ${when(earlier.reservedAt)} and not yet sent`}, in ${here ? 'this room' : earlier.visibility === 'private' ? 'a one-to-one room' : 'another room'}${here ? ` (${earlier.statement})` : ''}. Do not ask it again: wait for the answer. If the earlier question is dead, settle it first with POST /api/conversations/${earlier.conversationId}/tree/asks/${earlier.id}/settle${earlier.projectId === projectId ? `; GET /api/conversations/${earlier.conversationId}/tree/asks lists it with your project's other asks and their points` : ''}. ${TREE_ASK_OTHER_MATTER}`;
}

export async function outstandingInRoom(
  tx: Executor,
  conversationId: string,
  personKey: string,
  projectId: string,
) {
  const [row] = await tx
    .select()
    .from(conversationAsks)
    .where(
      and(
        eq(conversationAsks.conversationId, conversationId),
        eq(conversationAsks.personKey, personKey),
        eq(conversationAsks.projectId, projectId),
        inArray(conversationAsks.state, ['reserved', 'sent']),
      ),
    )
    .limit(1);
  return row;
}

export async function latestMessageId(tx: Executor, conversationId: string) {
  const [row] = await tx
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, conversationId))
    .orderBy(desc(conversationMessages.seq))
    .limit(1);
  return row?.id ?? null;
}

export async function openAskPoint(
  tx: Executor,
  channel: Channel,
  project: string | null,
  subject: string,
  bornOf: string,
) {
  const [point] = await tx
    .insert(conversationNodes)
    .values({
      conversationId: channel.id,
      projectId: project,
      kind: 'wait',
      statement: subject,
      visibility: channel.visibility,
      bornMessageId: bornOf,
    })
    .returning({ id: conversationNodes.id });
  if (!point) throw new Error('conversations: opening the point of an ask returned no row');
  return point.id;
}
