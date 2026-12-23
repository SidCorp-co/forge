import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { no, type Outcome } from './outcome.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The tree's doors name a message by its transcript id; a receiver is handed the chat server's id beside it and
 * passes it first (7 of 11 measured turns, ISS-2118). A chat id of this thread is resolved to the stored message
 * here; one that matches none or several of them is refused by name, never guessed.
 */
async function transcriptIdOf(conversationId: string, given: string, at: string) {
  if (UUID.test(given)) return { ok: true as const, id: given };
  const found = await db
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.externalId, given),
      ),
    )
    .limit(2);
  if (found.length === 1 && found[0]) return { ok: true as const, id: found[0].id };
  return {
    ok: false as const,
    out: no<never>(
      'SUPPORT_REFUSED',
      at,
      found.length === 0
        ? `"${given}" is neither a transcript id nor the chat id of a message of this thread: send the \`place\` id you were handed`
        : `the chat id "${given}" names more than one message of this thread: send the transcript id (the \`place\` id you were handed)`,
    ),
  };
}

/** The payload with its message ids (`message`, and a decision's `evidence`) as transcript ids, or the refusal. */
export async function withTranscriptIds(
  conversationId: string,
  payload: unknown,
): Promise<{ ok: true; payload: unknown } | { ok: false; out: Outcome<never> }> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { ok: true, payload };
  }
  const next: Record<string, unknown> = { ...payload };
  if (typeof next.message === 'string') {
    const r = await transcriptIdOf(conversationId, next.message, '/body/message');
    if (!r.ok) return r;
    next.message = r.id;
  }
  if (Array.isArray(next.evidence)) {
    const ids: unknown[] = [];
    for (const [i, e] of next.evidence.entries()) {
      if (typeof e !== 'string') {
        ids.push(e);
        continue;
      }
      const r = await transcriptIdOf(conversationId, e, `/body/evidence/${i}`);
      if (!r.ok) return r;
      ids.push(r.id);
    }
    next.evidence = ids;
  }
  return { ok: true, payload: next };
}
