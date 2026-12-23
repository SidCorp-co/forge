import { and, eq } from 'drizzle-orm';
import { type MessageReads, messageReadsOf } from '../conversations/index.js';
import { db } from '../db/client.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { receiverMarkOf } from './receiver-state.js';
import type { ActionRow } from './store.js';
import { treeFactsOf } from './tree-facts.js';

export type HandedTree = { room: string; message: string } & (
  | { placed: false; receiverFailed?: string }
  | ({ placed: true } & MessageReads)
);

export async function handedTreeOf(
  rows: readonly ActionRow[],
): Promise<ReadonlyMap<string, HandedTree>> {
  const at = rows.flatMap((r) =>
    r.actorKind === 'member' && r.conversationId && r.externalId && !isContext(r)
      ? [
          {
            id: r.id,
            conversation: r.conversationId,
            external: r.externalId,
            output: r.output,
          },
        ]
      : [],
  );
  const out = new Map<string, HandedTree>();
  if (at.length === 0) return out;
  const facts = await treeFactsOf(at);
  for (const a of at) {
    const f = facts.get(`${a.conversation}|${a.external}`);
    if (!f) continue;
    const ids = { room: f.conversation, message: f.message };
    const reads = f.placed ? await messageReadsOf(f.conversation, f.message) : null;
    const cause = receiverMarkOf(a.output)?.cause;
    out.set(
      a.id,
      reads
        ? { ...ids, placed: true, ...reads }
        : { ...ids, placed: false, ...(cause ? { receiverFailed: cause } : {}) },
    );
  }
  return out;
}

const isContext = (r: ActionRow): boolean =>
  Boolean((r.input as { context?: unknown } | null)?.context);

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
