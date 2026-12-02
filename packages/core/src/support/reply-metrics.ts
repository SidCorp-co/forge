// A project's reply metrics line for the owner's daily review (ISS-1524): over the review's window,
// replies per message, how long a reply runs, the reply audit's findings by rule, and the looks taken
// before a claim of what a screen shows. It is computed from the rows core already holds, the reply
// rows' length and screen marks (`screen-claims.ts`) and the audit's verdicts, and reads no message
// text: a reply's length is measured in the database and only the number comes back.

import { and, eq, gte, lt, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { supportReplyVerdicts } from '../db/schema-support-verdicts.js';

export interface ReplyMetrics {
  /** Messages members wrote, and replies the room agents posted, in the window. */
  messages: number;
  replies: number;
  /** Reply length in characters: the median and the longest; zero with no reply. */
  medianLength: number;
  maxLength: number;
  /** Replies the audit judged, and its findings by rule (a rule counted once per reply). */
  audited: number;
  findingsByRule: Record<string, number>;
  /** Replies that said what a screen shows, and how many of those had a look taken in their turn. */
  screenClaims: number;
  looked: number;
}

const median = (xs: readonly number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2
    ? (s[mid] as number)
    : Math.round(((s[mid - 1] as number) + (s[mid] as number)) / 2);
};

/** The metrics from the counted rows: lengths and screen marks of replies, and the audit's failed lines per verdict. */
export function replyMetricsOf(input: {
  messages: number;
  replies: readonly { length: number; screen: { looks: readonly unknown[] } | null }[];
  verdicts: readonly { failed: readonly string[] }[];
}): ReplyMetrics {
  const lengths = input.replies.map((r) => r.length);
  const claims = input.replies.filter((r) => r.screen);
  const findingsByRule: Record<string, number> = {};
  for (const v of input.verdicts) {
    for (const rule of new Set(v.failed)) findingsByRule[rule] = (findingsByRule[rule] ?? 0) + 1;
  }
  return {
    messages: input.messages,
    replies: input.replies.length,
    medianLength: median(lengths),
    maxLength: lengths.length ? Math.max(...lengths) : 0,
    audited: input.verdicts.length,
    findingsByRule,
    screenClaims: claims.length,
    looked: claims.filter((r) => (r.screen?.looks.length ?? 0) > 0).length,
  };
}

/** The one line the review carries, in the facts' own words: the master reports it in its own. */
export function replyMetricsLine(m: ReplyMetrics): string {
  if (m.replies === 0 && m.messages === 0) return 'no room message or reply in the window';
  const per =
    m.messages === 0 ? 'no message' : `${(m.replies / m.messages).toFixed(2)} replies per message`;
  const rules = Object.entries(m.findingsByRule)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([rule, n]) => `${rule} ${n}`)
    .join(', ');
  return `${m.replies} replies to ${m.messages} messages (${per}); reply length median ${m.medianLength}, longest ${m.maxLength} characters; audit findings by rule over ${m.audited} audited replies: ${rules || 'none'}; screen claims ${m.screenClaims}, ${m.looked} with a look taken before`;
}

/** The project's metrics over `[since, until)`, read from its reply rows and audit verdicts. */
export async function readReplyMetrics(
  projectId: string,
  since: Date,
  until: Date,
): Promise<ReplyMetrics> {
  const window = (col: AnyPgColumn) => and(gte(col, since), lt(col, until));
  const [{ n: messages } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.projectId, projectId),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        window(supportActions.createdAt),
      ),
    );
  const replies = await db
    .select({
      length: sql<number>`coalesce(char_length(${supportActions.input}->>'text'), 0)::int`,
      screen: sql<{ looks: unknown[] } | null>`${supportActions.output}->'screen'`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.projectId, projectId),
        eq(supportActions.kind, 'reply'),
        window(supportActions.createdAt),
      ),
    );
  const verdicts = await db
    .select({ failed: supportReplyVerdicts.failed })
    .from(supportReplyVerdicts)
    .where(
      and(
        eq(supportReplyVerdicts.projectId, projectId),
        eq(supportReplyVerdicts.agent, 'room'),
        window(supportReplyVerdicts.auditedAt),
      ),
    );
  return replyMetricsOf({ messages, replies, verdicts });
}

/** The line itself for a project's window: what the daily review's port hands on. */
export const replyMetricsLineOf = async (projectId: string, since: Date, until: Date) =>
  replyMetricsLine(await readReplyMetrics(projectId, since, until));
