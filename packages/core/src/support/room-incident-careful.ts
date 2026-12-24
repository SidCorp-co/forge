// What a thread in careful mode is shown before its agent answers (REQ-138 revision 4, ISS-2138): the decisions that
// stand in that thread. Facts for the turn, read for one thread only; nothing here refuses or holds a post.

import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationDecisions } from '../db/schema-conversation-tree.js';
import { threadConversation } from './thread-conversation.js';

const DECISIONS_SHOWN = 20;
const STATEMENT_MAX = 300;

/** The effective tree decisions recorded in this thread's own conversation, one line each, oldest first. */
export async function threadDecisionLines(roomId: string, thread: string): Promise<string[]> {
  const conversationId = await threadConversation(roomId, thread);
  if (!conversationId) return [];
  const rows = await db
    .select()
    .from(conversationDecisions)
    .where(
      and(
        eq(conversationDecisions.conversationId, conversationId),
        eq(conversationDecisions.state, 'effective'),
      ),
    )
    .orderBy(asc(conversationDecisions.createdAt))
    .limit(DECISIONS_SHOWN);
  return rows.map(
    (d) =>
      `${d.decidedByLabel ?? d.decidedByKey} on "${d.subject}": ${d.statement.slice(0, STATEMENT_MAX)} (${d.createdAt.toISOString()}, decision ${d.id})`,
  );
}
