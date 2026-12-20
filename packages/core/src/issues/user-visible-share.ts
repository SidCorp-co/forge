// REQ-137 BC-1 reads its own bar from data: of the issues marked user-visible in the window, the
// share that link to a requirement (the bar is 80% over 30 days). Core only reads it, never refuses
// on it: an issue marked user-visible with no requirement is the Product's gap to name, not input
// to refuse (`VISION: kernel-hard-policy-soft`). The mark is `issues.user_visible`, written by
// `user-visible-routes.ts`.

import { eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';

export const USER_VISIBLE_SHARE_BAR = 0.8;
export const USER_VISIBLE_SHARE_DAYS = 30;

export interface UserVisibleShare {
  days: number;
  /** Issues marked user-visible in the window. */
  marked: number;
  /** Of those, the ones linked to a requirement. */
  linked: number;
  /** The keys of the marked issues with no requirement, oldest first, so the gap is named. */
  unlinked: string[];
  /** linked / marked, or null where nothing was marked. */
  share: number | null;
  bar: number;
  /** Whether the bar holds; null where nothing was marked. */
  holds: boolean | null;
}

export async function userVisibleShareOf(
  projectId: string,
  days: number = USER_VISIBLE_SHARE_DAYS,
): Promise<UserVisibleShare> {
  const rows = (await db.execute(sql`
    SELECT i.iss_seq, (i.requirement_id IS NOT NULL) AS linked
      FROM issues i
     WHERE i.project_id = ${projectId}::uuid
       AND i.user_visible = true
       AND i.user_visible_at >= now() - make_interval(days => ${days}::int)
     ORDER BY i.user_visible_at, i.iss_seq
  `)) as unknown as Array<{ iss_seq: number; linked: boolean }>;
  const linked = rows.filter((r) => r.linked).length;
  const marked = rows.length;
  const share = marked === 0 ? null : linked / marked;
  return {
    days,
    marked,
    linked,
    unlinked: rows.filter((r) => !r.linked).map((r) => `ISS-${r.iss_seq}`),
    share,
    bar: USER_VISIBLE_SHARE_BAR,
    holds: share === null ? null : share >= USER_VISIBLE_SHARE_BAR,
  };
}

/** Writes the mark and who made it; false where the issue is gone. */
export async function markUserVisible(
  issueId: string,
  userVisible: boolean,
  by: string,
): Promise<boolean> {
  const [row] = await db
    .update(issues)
    .set({ userVisible, userVisibleBy: by, userVisibleAt: new Date() })
    .where(eq(issues.id, issueId))
    .returning({ id: issues.id });
  return row !== undefined;
}
