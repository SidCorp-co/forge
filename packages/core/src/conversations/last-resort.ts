// The lines core says in a chat thread on its own (ISS-875, owner 2026-11-02): the cases where the
// agent cannot speak — no box runs it, its turn failed, or the person is past the room's message
// limit. A support room is told only the last (ISS-1531, `support/last-resort.ts`): its error
// notices go to the project's technical channel, never to the people of the room. Every other silence is the agent's to break, so core never stands in for an
// answer the agent could give. Each line is plain Vietnamese with no internal code, and a thread
// is told at most once while it waits, whichever of the three it would be: the claim is a row, so a
// restart does not tell the thread again. A door whose agent later answers the thread gives the
// claim back (`releaseLastResort`), so a later wait in it is told again (ISS-977).

import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationLastResorts } from '../db/schema-conversations.js';

export type LastResortKind = 'offline' | 'turn_failed' | 'rate_limited';

export const LAST_RESORT_LINES: Readonly<Record<Exclude<LastResortKind, 'rate_limited'>, string>> =
  {
    offline:
      'Trợ lý hiện chưa hoạt động. Tin nhắn của bạn đã được ghi lại và sẽ được trả lời ngay khi trợ lý hoạt động trở lại.', // i18n-allow: core's last-resort chat line, Vietnamese by owner ruling (ISS-875)
    turn_failed:
      'Trợ lý gặp sự cố nên chưa trả lời được tin nhắn này. Bạn vui lòng gửi lại sau ít phút nhé.', // i18n-allow: core's last-resort chat line, Vietnamese by owner ruling (ISS-875)
  };

/**
 * The `rate_limited` line, about the one account that wrote past the room's cap (ISS-1601): it names
 * that account, so a thread where several people write never reads it as aimed at another, and says
 * the span the cap counts over, a minute. `who` is the name the account writes under in the room.
 */
export function rateLimitedLine(who: string | null): string {
  const name = who?.trim() ? who.trim() : 'bạn'; // i18n-allow: core's last-resort chat line, Vietnamese by owner ruling (ISS-875)
  return `Chào ${name}, bạn đã gửi khá nhiều tin nhắn trong một phút qua. Bạn vui lòng đợi một lát nhé, các tin nhắn của bạn vẫn được ghi lại.`; // i18n-allow: core's last-resort chat line, Vietnamese by owner ruling (ISS-875, ISS-1601)
}

/**
 * The `turn_failed` line a support thread was told before ISS-1531, kept so a master reading an old
 * thread (`master-thread-read.ts`) still names it as core's. A support room is no longer told it:
 * a failed turn goes to the project's technical channel (`support/last-resort.ts`).
 */
export const STILL_QUEUED_LINE =
  'Trợ lý đang gặp sự cố nên chưa trả lời được ngay. Tin nhắn của bạn vẫn được giữ lại, trợ lý sẽ trả lời ngay khi có thể.'; // i18n-allow: core's last-resort chat line, Vietnamese by owner ruling (ISS-875, ISS-977)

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

/** The line a kind says on its own; the `rate_limited` line is about one account, so it is always handed in. */
function defaultLineOf(kind: LastResortKind): string {
  if (kind === 'rate_limited') {
    throw new Error(
      'the rate_limited last-resort line names an account: pass rateLimitedLine(who)',
    );
  }
  return LAST_RESORT_LINES[kind];
}

/**
 * Claim the thread's one last-resort line: the line to post (`line`, the kind's own by default), or
 * null where the thread was already told one. Claimed before it is posted, so two paths racing to
 * tell the same thread post once.
 */
export async function claimLastResort(
  place: LastResortPlace,
  kind: LastResortKind,
  line: string = defaultLineOf(kind),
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
