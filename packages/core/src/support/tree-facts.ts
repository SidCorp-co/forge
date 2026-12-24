import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  conversationDecisions,
  conversationNodes,
  conversationPlacements,
} from '../db/schema-conversation-tree.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { isExchange } from './placed-exchange.js';

export interface TreeFact {
  conversation: string;
  message: string;
  placed: boolean;
  /** The projects of the points it was placed on, as the receiver named them (ISS-2111). */
  projects: string[];
  exchange: boolean;
  /**
   * The decisions that stand on this message as evidence: the receiver's placement of it (a decision
   * it took by `assumption` or `precedent` says so in `basis`), shown to every project the message is
   * placed on, so a master placed on another project's thread reads why (ISS-2227).
   */
  decisions: { id: string; basis: string; project: string; statement: string }[];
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
          placedAt: conversationPlacements.createdAt,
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
  const decisions = messages.length
    ? await db
        .select({
          id: conversationDecisions.id,
          basis: conversationDecisions.basis,
          project: conversationDecisions.projectId,
          statement: conversationDecisions.statement,
          evidence: conversationDecisions.evidence,
        })
        .from(conversationDecisions)
        .where(
          and(
            eq(conversationDecisions.state, 'effective'),
            sql`${conversationDecisions.evidence} && ARRAY[${sql.join(
              messages.map((m) => sql`${m.id}::uuid`),
              sql`, `,
            )}]::uuid[]`,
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
      decisions: decisions
        .filter((d) => d.evidence.includes(m.id))
        .map(({ id, basis, project, statement }) => ({ id, basis, project, statement })),
    });
  }
  return out;
}
