// What a refused draft teaches (ISS-1602, owner 2026-12-05): the guards run on every draft and every
// one that tripped comes back in one refusal, each naming its span and the form that passes; a turn
// whose third draft is still refused is told to end in a stated handoff through the existing door,
// never on a reaction alone. Core posts nothing for the agent: this is the text it reads as it acts.

import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import type { Refusal } from './refusals.js';

/** The refused draft after which a refusal names the handoff. */
export const HANDOFF_AFTER = 3;

/** How many different drafts of this thread were refused since the person last wrote, this one included. */
export async function refusedDraftsSince(roomId: string, thread: string): Promise<number> {
  const rows = await db
    .select({ kind: supportActions.kind, input: supportActions.input })
    .from(supportActions)
    .where(and(eq(supportActions.roomId, roomId), eq(supportActions.thread, thread)))
    .orderBy(desc(supportActions.createdAt), desc(supportActions.id))
    .limit(60);
  const drafts = new Set<string>();
  for (const row of rows) {
    if (row.kind === 'message_in') break;
    const text = (row.input as { text?: unknown } | null)?.text;
    if (row.kind === 'refused' && typeof text === 'string') drafts.add(text);
  }
  return drafts.size;
}

/** The sentence a refusal of the third draft ends on: the stated handoff, by the door that exists. */
export const HANDOFF_LINE =
  'This is the third draft refused in this turn: stop redrafting. End the turn by stating the need in a case, never on a reaction alone: support.case_say { title, body, thread, waitOn: { role: master } } says what the person asked and what held your drafts back (support.ask_owner where only the owner decides), then post the one short line the refusals above allow, or a reaction beside it.';

/**
 * `refusals` with the handoff added to the last one once `drafts` reaches the third; unchanged before.
 */
export function withHandoff(refusals: Refusal[], drafts: number): Refusal[] {
  if (drafts < HANDOFF_AFTER || refusals.length === 0) return refusals;
  return refusals.map((r, i) =>
    i === refusals.length - 1 ? { ...r, detail: `${r.detail} ${HANDOFF_LINE}` } : r,
  );
}
