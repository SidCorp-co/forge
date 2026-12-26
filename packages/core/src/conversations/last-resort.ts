// One notice per waiting thread (ISS-875, ISS-977): where no agent can speak in a room, its facts go to
// the project's technical channel (`support/last-resort.ts`), claimed here so a thread's wait is told
// once, and given back (`releaseLastResort`) once a turn answers there. Core posts no line of its own
// in a person's thread: a failed turn leaves the messages owed (`window-owed.ts`, ISS-2111 c16).

import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationLastResorts } from '../db/schema-conversations.js';

export type LastResortKind = 'offline' | 'turn_failed' | 'rate_limited';

/**
 * The thread a line goes into, as its chat server knows it: the adapter, and that adapter's venue
 * id for the thread itself (a Rocket.Chat thread is `<namespace> <rid> <tmid>`, the same id a
 * support thread and an assistant's thread venue carry), so both doors into one thread share its
 * one line.
 */
export interface LastResortPlace {
  adapter: string;
  venue: string;
}

/**
 * Claim the thread's one last-resort notice: `line`, the facts handed on, or
 * null where the thread was already told one. Claimed before it is posted, so two paths racing to
 * tell the same thread post once.
 */
export async function claimLastResort(
  place: LastResortPlace,
  kind: LastResortKind,
  line: string,
): Promise<string | null> {
  const rows = await db
    .insert(conversationLastResorts)
    .values({ adapter: place.adapter, venue: place.venue, kind })
    .onConflictDoNothing()
    .returning({ kind: conversationLastResorts.kind });
  return rows.length > 0 ? line : null;
}

/**
 * Give a thread's claim back: its line could not be posted, or the agent has since answered in it,
 * so a later case may tell the thread again. True where a claim was held, so one caller alone ends it.
 */
export async function releaseLastResort(place: LastResortPlace): Promise<boolean> {
  const gone = await db
    .delete(conversationLastResorts)
    .where(
      and(
        eq(conversationLastResorts.adapter, place.adapter),
        eq(conversationLastResorts.venue, place.venue),
      ),
    )
    .returning({ venue: conversationLastResorts.venue });
  return gone.length > 0;
}
