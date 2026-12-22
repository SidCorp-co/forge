// A promised time derived from the queue (REQ-130 BC-7, ISS-2042): an issue nothing blocks is promised
// for today with the next concrete step, never moved to a later day. A promise naming a later day must
// name what blocks or waits; one that names nothing is flagged to the binding owner. Core flags and
// teaches: it never rewrites the promise or refuses it (VISION: kernel-hard-policy-soft). The promise
// is read from the structured act an agent takes an ask with (`owner-ask-routes.ts`), never from prose.

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { blockedByUnsettledSql } from '../issues/index.js';

/** Where the owner reads the day: Asia/Ho_Chi_Minh, UTC+7. */
const LOCAL_OFFSET_MS = 7 * 3_600_000;
const dayOf = (d: Date) => new Date(d.getTime() + LOCAL_OFFSET_MS).toISOString().slice(0, 10);

/** True where `dueAt` falls on a later local day than `now`. */
export const namesALaterDay = (dueAt: Date, now: Date): boolean => dayOf(dueAt) > dayOf(now);

/** The first later local day a promise's words name as day/month ("em lam 24/12"), else null. */
export function laterDayInWords(text: string | null | undefined, now: Date): string | null {
  const today = dayOf(now);
  const year = Number(today.slice(0, 4));
  for (const m of (text ?? '').matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?![\d/])/g)) {
    const [d, mo] = [Number(m[1]), Number(m[2])];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    const iso = (y: number) => `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const day = iso(m[3] ? Number(m[3]) : year);
    if (day > today) return day;
  }
  return null;
}

/** Statuses whose issue waits on a person or a resource, so a later day has a stated reason. */
const WAITING = new Set(['needs_info', 'on_hold', 'waiting']);

export interface PromiseFlag {
  day: string;
  /** What the agent reads back: what is wrong and what to do, never an order. */
  teaching: string;
}

/** The flag a promise raises, or null: a time today, one that names what waits, or one on a blocked issue. */
export async function promiseFlagOf(args: {
  dueAt: Date;
  now: Date;
  waitsOn: string | null | undefined;
  issueId: string | null | undefined;
  /** What the ask says: a later day written there counts as a promise of it. */
  what?: string | null | undefined;
}): Promise<PromiseFlag | null> {
  const wordsDay = laterDayInWords(args.what, args.now);
  if (!namesALaterDay(args.dueAt, args.now) && !wordsDay) return null;
  if (args.waitsOn?.trim()) return null;
  if (args.issueId) {
    const [row] = (await db.execute(sql`
      SELECT i.status, ${blockedByUnsettledSql({ issueId: sql`i.id`, projectId: sql`i.project_id` })} AS blocked
        FROM issues i WHERE i.id = ${args.issueId}::uuid
    `)) as unknown as Array<{ status: string; blocked: boolean }>;
    if (row && (row.blocked || WAITING.has(row.status))) return null;
  }
  const day = namesALaterDay(args.dueAt, args.now)
    ? dayOf(args.dueAt)
    : (wordsDay ?? dayOf(args.dueAt));
  return {
    day,
    teaching: `You promised ${day}, a later day, and named nothing that blocks or waits${args.issueId ? ', and nothing blocks that issue' : ''}: the owner was told. A promised time comes from the queue: work nothing blocks is promised for today with its next concrete step. If something does hold it, say what in waitsOn (PATCH the ask); otherwise move the due to today.`,
  };
}
