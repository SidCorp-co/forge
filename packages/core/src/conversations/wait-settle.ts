import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationNodes } from '../db/schema-conversation-tree.js';

const LIVE = ['open', 'waiting'] as const;

/**
 * Closes the live wait nodes of a project whose statement or fields match `pattern` (a Postgres
 * regex) and whose birth `settles` says the record has answered. Returns the ids it closed. The
 * support module decides what settles a wait; this module owns the node table the close writes.
 */
export async function closeLiveWaitsMatching(
  projectId: string,
  pattern: string,
  settles: (born: Date) => boolean,
): Promise<string[]> {
  const waits = await db
    .select({ id: conversationNodes.id, createdAt: conversationNodes.createdAt })
    .from(conversationNodes)
    .where(
      and(
        eq(conversationNodes.projectId, projectId),
        eq(conversationNodes.kind, 'wait'),
        inArray(conversationNodes.state, [...LIVE]),
        sql`(${conversationNodes.statement} ~* ${pattern} OR ${conversationNodes.fields}::text ~* ${pattern})`,
      ),
    );
  const settled = waits.filter((w) => settles(w.createdAt)).map((w) => w.id);
  if (settled.length === 0) return [];
  const now = new Date();
  await db
    .update(conversationNodes)
    .set({ state: 'closed', closedAt: now, lastTouchedAt: now })
    .where(
      and(inArray(conversationNodes.id, settled), inArray(conversationNodes.state, [...LIVE])),
    );
  return settled;
}
