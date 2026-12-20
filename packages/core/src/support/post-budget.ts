// What a turn shows the room agent of posting, as facts (ISS-1535, REQ-111; owner 2026-12-03: "it is
// spamming terribly"). A thread takes one post per fifteen minutes unless the person wrote again, an
// ask to a person holds at most three decisions (each with its options and a recommendation), and a
// correction edits the agent's own post (`reply-edit.ts`). The turn is handed the thread's budget as
// a fact, with how long ago the agent last posted there, the way it is handed when it last read
// (`dated-reads.ts`). Core refuses and folds nothing in a room: what a post over the budget, a
// correction posted anew or an ask of more decisions comes to is counted per room (`reply-metrics.ts`)
// and named in the audit, and the agent decides what to do with the facts.

import {
  SUPPORT_ASK_DECISIONS_MAX,
  SUPPORT_POST_BUDGET_MINUTES,
} from '@forge/contracts/support-edit';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';

/** A thread the agent posted in lately: when it last did, and whether the person wrote since. */
export interface RecentPost {
  thread: string;
  at: Date;
  personWroteSince: boolean;
}

const minutesAgo = (at: Date, now: Date) =>
  Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));

/** The note: the limits once, then each thread the agent posted in lately and where its budget stands. */
export function postingNote(recent: readonly RecentPost[], now: Date): string {
  const lead = `Posting, as facts: a thread takes one post per ${SUPPORT_POST_BUDGET_MINUTES} minutes unless the person wrote again; an ask to a person holds at most ${SUPPORT_ASK_DECISIONS_MAX} decisions, each with its options and a recommendation; a person's message gets one post for each matter in it, and a later word that only corrects it edits that post (support.edit); a question or a change of state is a new post, because an edit notifies nobody. Before you post, check your draft against these and the 3-line shape with support.draft_check { thread, draft }: shorten it, fold it into your next answer or edit your last post. Nothing is refused: breaches are counted per room.`;
  if (recent.length === 0) return lead;
  const lines = recent.map((r) => {
    const ago = minutesAgo(r.at, now);
    return r.personWroteSince
      ? `- thread ${r.thread}: your last post was ${ago} min ago and the person has written since: a new post is within the budget`
      : `- thread ${r.thread}: your last post was ${ago} min ago and the person has not written since: the budget holds for ${Math.max(0, SUPPORT_POST_BUDGET_MINUTES - ago)} more min`;
  });
  return `${lead}\n${lines.join('\n')}`;
}

/** The threads this session posted in within the budget window, newest first, one row each. */
export async function recentPosts(sessionId: string, now: Date): Promise<RecentPost[]> {
  const since = new Date(now.getTime() - SUPPORT_POST_BUDGET_MINUTES * 60_000);
  const rows = await db
    .select({
      thread: supportActions.thread,
      at: sql<Date>`max(${supportActions.createdAt})`.mapWith(supportActions.createdAt),
      roomId: supportActions.roomId,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.sessionId, sessionId),
        eq(supportActions.kind, 'reply'),
        gte(supportActions.createdAt, since),
      ),
    )
    .groupBy(supportActions.thread, supportActions.roomId)
    .orderBy(desc(sql`max(${supportActions.createdAt})`))
    .limit(8);
  const out: RecentPost[] = [];
  for (const r of rows) {
    const [wrote] = await db
      .select({ id: supportActions.id })
      .from(supportActions)
      .where(
        and(
          eq(supportActions.roomId, r.roomId),
          eq(supportActions.thread, r.thread),
          eq(supportActions.kind, 'message_in'),
          eq(supportActions.actorKind, 'member'),
          gte(supportActions.createdAt, r.at),
        ),
      )
      .limit(1);
    out.push({ thread: r.thread, at: r.at, personWroteSince: Boolean(wrote) });
  }
  return out;
}

/**
 * The posting note for a session's next turn: always on a cold turn, which is briefed afresh, and on a
 * resident one only where the agent posted lately, since the limits stand in its context already and
 * only a thread's own standing is news.
 */
export async function postingNoteOf(
  sessionId: string,
  cold: boolean,
  now = new Date(),
): Promise<string | null> {
  const recent = await recentPosts(sessionId, now);
  return cold || recent.length > 0 ? postingNote(recent, now) : null;
}

/** The agent's latest reply in a thread, and whether the person wrote after it. */
export async function lastPost(
  roomId: string,
  thread: string,
): Promise<{ at: Date; messageId: string | null; personWroteSince: boolean } | null> {
  const [last] = await db
    .select({ at: supportActions.createdAt, messageId: supportActions.externalId })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'reply'),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  if (!last) return null;
  const [wrote] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        gte(supportActions.createdAt, last.at),
      ),
    )
    .limit(1);
  return { ...last, personWroteSince: Boolean(wrote) };
}

/**
 * What the agent is told of the post it just made, as facts and never as a refusal: it stood over the
 * thread's budget, it asked more decisions than the limit, or its words correct an earlier post that
 * `support.edit` would have changed in place. Nothing here undoes the post.
 */
export function postedFacts(input: {
  previous: { at: Date; messageId: string | null; personWroteSince: boolean } | null;
  now: Date;
  decisions: number;
  correction: boolean;
}): string[] {
  const out: string[] = [];
  const { previous: p } = input;
  const inBudget =
    p !== null && input.now.getTime() - p.at.getTime() < SUPPORT_POST_BUDGET_MINUTES * 60_000;
  if (p && inBudget && !p.personWroteSince) {
    out.push(
      `Your previous post in this thread was ${minutesAgo(p.at, input.now)} min ago and the person has not written since: this is over the budget of one post per ${SUPPORT_POST_BUDGET_MINUTES} minutes and it stands.${p.messageId ? ` Where what you add only corrects that post, edit it: support.edit { thread, message: "${p.messageId}", text }; a question or a change of state is a new post.` : ''}`,
    );
  }
  if (input.correction && p?.messageId && !p.personWroteSince) {
    out.push(
      `These words correct an earlier post, and it stands beside this one: a correction edits your own post, support.edit { thread, message: "${p.messageId}", text }.`,
    );
  }
  if (input.decisions > SUPPORT_ASK_DECISIONS_MAX) {
    out.push(
      `This post asks ${input.decisions} decisions and the limit is ${SUPPORT_ASK_DECISIONS_MAX}, each with its options and a recommendation; the rest wait for the next round.`,
    );
  }
  return out;
}
