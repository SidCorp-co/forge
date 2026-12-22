// A declined turn completes only once its window is placed (REQ-143 BC-3).

import { and, asc, between, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationMessages, conversationWindows } from '../db/schema-conversations.js';

export type WindowPlacement =
  | { found: false }
  | { found: true; checked: number; unplaced: { id: string; seq: number }[] };

export async function windowPlacement(windowId: string): Promise<WindowPlacement> {
  const [window] = await db
    .select({
      conversationId: conversationWindows.conversationId,
      firstSeq: conversationWindows.firstSeq,
      lastSeq: conversationWindows.lastSeq,
    })
    .from(conversationWindows)
    .where(eq(conversationWindows.id, windowId))
    .limit(1);
  if (!window) return { found: false };
  const rows = await db
    .select({
      id: conversationMessages.id,
      seq: conversationMessages.seq,
      placed: sql<boolean>`EXISTS (SELECT 1 FROM conversation_placements p WHERE p.message_id = "conversation_messages"."id")`,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, window.conversationId),
        eq(conversationMessages.role, 'user'),
        between(conversationMessages.seq, window.firstSeq, window.lastSeq),
      ),
    )
    .orderBy(asc(conversationMessages.seq));
  return {
    found: true,
    checked: rows.length,
    unplaced: rows.filter((r) => !r.placed).map((r) => ({ id: r.id, seq: r.seq })),
  };
}

export function unplacedRefusal(windowId: string, placement: WindowPlacement): string | null {
  if (!placement.found) {
    return `TREE_MESSAGE_NOT_PLACED: window ${windowId} is not in the room's record, so the messages it answered cannot be shown placed`;
  }
  if (placement.checked === 0) {
    return `TREE_MESSAGE_NOT_PLACED: window ${windowId} holds no inbound message to place, so declining it completes nothing`;
  }
  if (placement.unplaced.length === 0) return null;
  const ids = placement.unplaced.map((m) => m.id).join(', ');
  return `TREE_MESSAGE_NOT_PLACED: the turn declined to reply and left ${placement.unplaced.length} of ${placement.checked} message(s) unplaced (${ids}); place each (POST /api/conversations/<room>/tree/place) before declining, because a message completes only once it is placed`;
}
