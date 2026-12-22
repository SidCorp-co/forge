import { and, desc, eq, gte, like, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { checkThreadOf } from './rules.js';

export const STALE_DIGEST_WINDOW_MS = 3_600_000;

const WINDOWED_KINDS: ReadonlySet<string> = new Set(['stale-issues']);

export const isWindowedNotice = (kind: string) => WINDOWED_KINDS.has(kind);

export const checkNameOf = (thread: string) => thread.split(':')[1] ?? '';

export const noticeCheckOf = (kind: string, slug: string) => `${kind}-${slug}`;

export async function noticeInWindow(
  check: string,
  windowMs: number,
  now: Date,
  opts: { posted: boolean; except?: string },
): Promise<{ thread: string; at: Date } | null> {
  const [row] = await db
    .select({ thread: supportActions.thread, at: supportActions.createdAt })
    .from(supportActions)
    .where(
      and(
        like(supportActions.thread, `${checkThreadOf(check, '')}%`),
        eq(supportActions.kind, opts.posted ? 'check_posted' : 'message_in'),
        gte(supportActions.createdAt, new Date(now.getTime() - windowMs)),
        opts.except ? ne(supportActions.thread, opts.except) : undefined,
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return row ?? null;
}
