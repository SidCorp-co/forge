import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationPlacements } from '../db/schema-conversation-tree.js';
import { conversationMessages } from '../db/schema-conversations.js';

export interface TreeFact {
  conversation: string;
  message: string;
  placed: boolean;
}

export async function treeFactsOf(
  at: readonly { conversation: string; external: string }[],
): Promise<Map<string, TreeFact>> {
  const out = new Map<string, TreeFact>();
  if (at.length === 0) return out;
  const messages = await db
    .select({
      id: conversationMessages.id,
      conversation: conversationMessages.conversationId,
      external: conversationMessages.externalId,
    })
    .from(conversationMessages)
    .where(
      and(
        inArray(conversationMessages.conversationId, [...new Set(at.map((a) => a.conversation))]),
        inArray(conversationMessages.externalId, [...new Set(at.map((a) => a.external))]),
        eq(conversationMessages.role, 'user'),
      ),
    );
  const placed = messages.length
    ? new Set(
        (
          await db
            .select({ id: conversationPlacements.messageId })
            .from(conversationPlacements)
            .where(
              inArray(
                conversationPlacements.messageId,
                messages.map((m) => m.id),
              ),
            )
        ).map((r) => r.id),
      )
    : new Set<string>();
  for (const m of messages) {
    if (!m.external) continue;
    out.set(`${m.conversation}|${m.external}`, {
      conversation: m.conversation,
      message: m.id,
      placed: placed.has(m.id),
    });
  }
  return out;
}
