import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationNodes, conversationPlacements } from '../db/schema-conversation-tree.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { isExchange } from './placed-exchange.js';

export interface TreeFact {
  conversation: string;
  message: string;
  placed: boolean;
  /** The projects of the points it was placed on, as the receiver named them (ISS-2111). */
  projects: string[];
  /** Placed only on points that ask nothing of anyone (`placed-exchange.ts`): an exchange between people, owed to no master. */
  exchange: boolean;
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
  const placements = messages.length
    ? await db
        .select({
          id: conversationPlacements.messageId,
          project: conversationNodes.projectId,
          kind: conversationNodes.kind,
          state: conversationNodes.state,
        })
        .from(conversationPlacements)
        .innerJoin(conversationNodes, eq(conversationNodes.id, conversationPlacements.nodeId))
        .where(
          inArray(
            conversationPlacements.messageId,
            messages.map((m) => m.id),
          ),
        )
    : [];
  const placed = new Set(placements.map((p) => p.id));
  for (const m of messages) {
    if (!m.external) continue;
    out.set(`${m.conversation}|${m.external}`, {
      conversation: m.conversation,
      message: m.id,
      placed: placed.has(m.id),
      exchange: isExchange(placements.filter((p) => p.id === m.id)),
      projects: [
        ...new Set(placements.flatMap((p) => (p.id === m.id && p.project ? [p.project] : []))),
      ],
    });
  }
  return out;
}
