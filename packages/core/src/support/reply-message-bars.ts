// The bar on posts to one message of a person (ISS-1535): one post answers a message, and a later word
// for it that only corrects it edits that post (`support.edit`); a question or a new state is a new post (ISS-1709). Read and counted from the reply rows, never refused
// (`reply-metrics.ts:barBreaches`).

import type { BarBreach, ReplyRow, RoomReplyMetrics } from './reply-metrics.js';

/** The rule a second post to one message breaks. */
export type MessageRule = 'post_per_message';

/** The most reply posts any one message of a person got, whenever they came; replies naming no message count none. */
export function maxPostsPerMessage(rows: readonly Pick<ReplyRow, 'question'>[]): number {
  const per = new Map<string, number>();
  for (const r of rows) if (r.question) per.set(r.question, (per.get(r.question) ?? 0) + 1);
  return Math.max(0, ...per.values());
}

export function messageBreaches(m: RoomReplyMetrics): BarBreach[] {
  return m.maxPostsPerMessage > 1
    ? [
        {
          room: m.room,
          rule: 'post_per_message',
          detail: `${m.maxPostsPerMessage} posts answered one message of a person, the bar is one: a later word that only corrects that post edits it (support.edit); a new question or a change of state is a new post`,
        },
      ]
    : [];
}
