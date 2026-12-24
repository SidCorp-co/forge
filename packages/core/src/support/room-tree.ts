import { and, eq } from 'drizzle-orm';
import { type MessageReads, messageReadsOf } from '../conversations/index.js';
import { db } from '../db/client.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { receiverMarkOf } from './receiver-state.js';
import type { ActionRow } from './store.js';
import { treeFactsOf } from './tree-facts.js';

export type HandedTree = { room: string; message: string } & (
  | { placed: false; receiverPlacing?: { seconds: number; says: string }; receiverFailed?: string }
  | ({ placed: true } & MessageReads)
);

const PLACING_SAYS = 'being placed: the receiver is still working on it';

// the room agent is handed a message after RECEIVER_HOLD_MS, the receiver may work until RECEIVER_WAIT_MS: it reads "placing" until the receiver failed, "failed" only then
export function receiverReadOf(
  output: unknown,
  createdAt: Date,
  now: Date,
): { receiverPlacing: { seconds: number; says: string } } | { receiverFailed: string } | null {
  const mark = receiverMarkOf(output);
  if (mark?.state === 'failed')
    return { receiverFailed: mark.cause ?? 'the receiver placed nothing' };
  if (mark && ['queued', 'pending', 'receiving'].includes(mark.state)) {
    const seconds = Math.max(0, Math.round((now.getTime() - createdAt.getTime()) / 1000));
    return { receiverPlacing: { seconds, says: PLACING_SAYS } };
  }
  return null;
}

export async function handedTreeOf(
  rows: readonly ActionRow[],
  now: Date = new Date(),
): Promise<ReadonlyMap<string, HandedTree>> {
  const at = rows.flatMap((r) =>
    r.actorKind === 'member' && r.conversationId && r.externalId && !isContext(r)
      ? [
          {
            id: r.id,
            conversation: r.conversationId,
            external: r.externalId,
            output: r.output,
            createdAt: r.createdAt,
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
    out.set(
      a.id,
      reads
        ? { ...ids, placed: true, ...reads }
        : { ...ids, placed: false, ...receiverReadOf(a.output, a.createdAt, now) },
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
