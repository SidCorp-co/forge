// A promised time derived from the queue (REQ-130 BC-7, ISS-2042): an issue nothing blocks is promised
// for today with the next concrete step, never moved to a later day. A promise naming a later day must
// name what blocks or waits; one that names nothing is flagged to the binding owner. Core flags and
// teaches: it never rewrites the promise or refuses it (VISION: kernel-hard-policy-soft). It is read
// from the act an agent takes an ask with (`owner-ask-routes.ts`) and from the words it writes
// (`promise-words.ts`): the ask's own text, an issue comment, a room post (`late-promise.ts`).

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { blockedByUnsettledSql } from '../issues/index.js';
import { taughtText } from '../knowledge/index.js';
import { laterDayPromised } from './promise-words.js';

/** Where the owner reads the day: Asia/Ho_Chi_Minh, UTC+7. */
const LOCAL_OFFSET_MS = 7 * 3_600_000;
const dayOf = (d: Date) => new Date(d.getTime() + LOCAL_OFFSET_MS).toISOString().slice(0, 10);

/** The taught text the flag reads back (migration 0912), with `{day}` and `{issueClause}` filled. */
const PROMISE_FLAG_SLUG = 'promise-later-day-flag';

/** True where `dueAt` falls on a later local day than `now`. */
export const namesALaterDay = (dueAt: Date, now: Date): boolean => dayOf(dueAt) > dayOf(now);

/** Statuses whose issue waits on a person or a resource, so a later day has a stated reason. */
const WAITING = new Set(['needs_info', 'on_hold', 'waiting']);

export interface PromiseFlag {
  day: string;
  /** What the agent reads back: what is wrong and what to do, never an order. */
  teaching: string;
}

export async function issueWaits(issueId: string): Promise<boolean> {
  const [row] = (await db.execute(sql`
    SELECT i.status, ${blockedByUnsettledSql({ issueId: sql`i.id`, projectId: sql`i.project_id` })} AS blocked
      FROM issues i WHERE i.id = ${issueId}::uuid
  `)) as unknown as Array<{ status: string; blocked: boolean }>;
  return row !== undefined && (row.blocked || WAITING.has(row.status));
}

/** The flag a promise raises, or null: a time today, one that names what waits, or one on a blocked issue. */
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
