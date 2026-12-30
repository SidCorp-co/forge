// A later-day promise naming nothing it waits on is flagged and taught, never refused (REQ-130 BC-7).

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { blockedByUnsettledSql } from '../issues/index.js';
import { taughtText } from '../knowledge/index.js';
import { laterDayPromised } from './promise-words.js';

const LOCAL_OFFSET_MS = 7 * 3_600_000;
const dayOf = (d: Date) => new Date(d.getTime() + LOCAL_OFFSET_MS).toISOString().slice(0, 10);

const PROMISE_FLAG_SLUG = 'promise-later-day-flag';

export const namesALaterDay = (dueAt: Date, now: Date): boolean => dayOf(dueAt) > dayOf(now);

const WAITING = new Set(['needs_info', 'on_hold', 'waiting']);

export interface PromiseFlag {
  day: string;
  teaching: string;
}

export async function issueWaits(issueId: string): Promise<boolean> {
  const [row] = (await db.execute(sql`
    SELECT i.status, ${blockedByUnsettledSql({ issueId: sql`i.id`, projectId: sql`i.project_id` })} AS blocked
      FROM issues i WHERE i.id = ${issueId}::uuid
  `)) as unknown as Array<{ status: string; blocked: boolean }>;
  return row !== undefined && (row.blocked || WAITING.has(row.status));
}

export async function promiseFlagOf(args: {
  dueAt: Date;
  what?: string;
  createdAt?: Date;
  now: Date;
  waitsOn: string | null | undefined;
  issueId: string | null | undefined;
}): Promise<PromiseFlag | null> {
  const day = namesALaterDay(args.dueAt, args.now)
    ? dayOf(args.dueAt)
    : laterDayPromised(args.what ?? '', args.createdAt ?? args.now);
  if (!day || args.waitsOn?.trim()) return null;
  if (args.issueId && (await issueWaits(args.issueId))) return null;
  const { body } = await taughtText(PROMISE_FLAG_SLUG);
  return {
    day,
    teaching: body
      .replaceAll('{day}', day)
      .replaceAll('{issueClause}', args.issueId ? ', and nothing blocks that issue' : ''),
  };
}
