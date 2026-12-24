import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationNodes } from '../db/schema-conversation-tree.js';

const LIVE = ['open', 'waiting'] as const;

export interface WaitSettleResult {
  /** The waits the record answered and this call closed. */
  closed: string[];
  /** The waits the record answered that stay live because a follow-up is attached to them, unanswered. */
  keptForFollowUp: string[];
}

const ENDED = ['closed', 'dropped'] as const;

/**
 * Closes the live wait nodes of a project whose statement or fields match `pattern` (a Postgres
 * regex) and whose birth `settles` says the record has answered. A wait that a person has since
 * followed up on (a live point attached under it, placed after the wait began) is not closed: the
 * record's outcome did not answer that follow-up, so the wait stays and is returned in
 * `keptForFollowUp` for the caller to say so. The support module decides what settles a wait; this
 * module owns the node table the close writes.
 */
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
        notInArray(conversationNodes.state, [...ENDED]),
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
