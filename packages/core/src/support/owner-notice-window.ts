import { and, eq, gt, like, lt, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { checkThreadOf } from './rules.js';

/** The owner reads one stale-issue digest a day (ISS-2072 c4). */
export const STALE_DIGEST_WINDOW_MS = 24 * 3_600_000;
/** Two firings closer than this are one day's: a minute-sweep hands the next day's a moment early or late. */
const SAME_DAY_MS = STALE_DIGEST_WINDOW_MS - 3_600_000;

const WINDOWED_KINDS: ReadonlySet<string> = new Set(['stale-issues']);

export const isWindowedNotice = (kind: string) => WINDOWED_KINDS.has(kind);

const checkNameOf = (thread: string) => thread.split(':')[1] ?? '';

export const noticeCheckOf = (kind: string, slug: string) => `${kind}-${slug}`;

/**
 * Whether another firing of this check, handed the same day as this one, was already posted. The
 * firings' own times are compared, so a digest answered late never holds the next day's back.
 */
export async function postedThatDay(thread: string): Promise<boolean> {
  const [mine] = await db
    .select({ at: supportActions.createdAt })
    .from(supportActions)
    .where(and(eq(supportActions.thread, thread), eq(supportActions.kind, 'message_in')))
    .limit(1);
  if (!mine) return false;
  const posted = alias(supportActions, 'posted');
  const [row] = await db
    .select({ thread: posted.thread })
    .from(posted)
    .innerJoin(
      supportActions,
      and(eq(supportActions.thread, posted.thread), eq(supportActions.kind, 'message_in')),
    )
    .where(
      and(
        like(posted.thread, `${checkThreadOf(checkNameOf(thread), '')}%`),
        ne(posted.thread, thread),
        eq(posted.kind, 'check_posted'),
        gt(supportActions.createdAt, new Date(mine.at.getTime() - SAME_DAY_MS)),
        lt(supportActions.createdAt, new Date(mine.at.getTime() + SAME_DAY_MS)),
      ),
    )
    .limit(1);
  return row !== undefined;
}
