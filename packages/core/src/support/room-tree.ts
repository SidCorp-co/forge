// A room answered by its own session reaches the tree through that session (ISS-2041, REQ-143 BC-3,
// BC-10): each member message it is handed names the ids the tree's place door takes, and the session's
// stated silence for a message completes it only once the tree holds a placement of it. The session's
// placements, asks and decisions are the same rows the receiver's are, so the shadow report counts them.

import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { treeFactsOf } from './master-thread-read.js';
import type { ActionRow } from './store.js';

/** What the head of a handed member message carries while the tree holds no placement of it. */
export interface UnplacedTree {
  room: string;
  message: string;
  placed: false;
}

/**
 * The member messages of a turn the room's tree does not yet hold, by record id, each with the room
 * and tree-message ids the place door takes. A fact the message's head carries, never an instruction
 * to place any one way: the guide `room-agent` teaches what to do with it.
 */
export async function unplacedTreeOf(
  rows: readonly ActionRow[],
): Promise<ReadonlyMap<string, UnplacedTree>> {
  const at = rows.flatMap((r) =>
    r.actorKind === 'member' && r.conversationId && r.externalId && !isContext(r)
      ? [{ id: r.id, conversation: r.conversationId, external: r.externalId }]
      : [],
  );
  const out = new Map<string, UnplacedTree>();
  if (at.length === 0) return out;
  const facts = await treeFactsOf(at);
  for (const a of at) {
    const f = facts.get(`${a.conversation}|${a.external}`);
    if (f && !f.placed) out.set(a.id, { room: f.conversation, message: f.message, placed: false });
  }
  return out;
}

const isContext = (r: ActionRow): boolean =>
  Boolean((r.input as { context?: unknown } | null)?.context);

/**
 * A silence naming a member's message completes it only once the tree holds a placement of it, as a
 * declined turn of a receiver does (`tree-completion.ts`): the refusal names the message and the door.
 * Null where the message is placed, or is not a message of this thread's transcript.
 */
export async function unplacedSilenceRefusal(
  conversationId: string,
  message: string | undefined,
): Promise<string | null> {
  if (!message) return null;
  const [row] = await db
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.externalId, message),
        eq(conversationMessages.role, 'user'),
      ),
    )
    .limit(1);
  if (!row) return null;
  const facts = await treeFactsOf([{ conversation: conversationId, external: message }]);
  const f = facts.get(`${conversationId}|${message}`);
  if (!f || f.placed) return null;
  return `TREE_MESSAGE_NOT_PLACED: message ${message} (tree message ${f.message}) is not placed in the room's tree, and a message completes only once it is placed: place it (POST /api/conversations/${conversationId}/tree/place, guide channel-tree), then stay silent on it. Nothing was recorded.`;
}
