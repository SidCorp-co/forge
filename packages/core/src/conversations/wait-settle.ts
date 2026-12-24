import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationNodes } from '../db/schema-conversation-tree.js';

const LIVE = ['open', 'waiting'] as const;

export interface WaitSettleResult {
  closed: string[];
  keptForFollowUp: string[];
}

/** A wait with a live follow-up under it stays open: the record's outcome did not answer that follow-up. */
export async function closeLiveWaitsMatching(
  projectId: string,
  pattern: string,
  settles: (born: Date) => boolean,
): Promise<WaitSettleResult> {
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
  const answered = waits.filter((w) => settles(w.createdAt)).map((w) => w.id);
  if (answered.length === 0) return { closed: [], keptForFollowUp: [] };
  const followed = await db
    .selectDistinct({ id: conversationNodes.parentId })
    .from(conversationNodes)
    .where(
      and(
        inArray(conversationNodes.parentId, answered),
        ne(conversationNodes.state, 'closed'),
        ne(conversationNodes.state, 'dropped'),
      ),
    );
  const kept = new Set(followed.flatMap((f) => (f.id ? [f.id] : [])));
  const settled = answered.filter((id) => !kept.has(id));
  const now = new Date();
  if (settled.length > 0)
    await db
      .update(conversationNodes)
      .set({ state: 'closed', closedAt: now, lastTouchedAt: now })
      .where(
        and(inArray(conversationNodes.id, settled), inArray(conversationNodes.state, [...LIVE])),
      );
  return { closed: settled, keptForFollowUp: [...kept] };
}
