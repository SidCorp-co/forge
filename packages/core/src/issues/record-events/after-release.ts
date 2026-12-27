// The criteria an issue's standing decisions record as judged after the release (ISS-1837): a
// `decision` carrying `judged-after-release` (`write.ts:assertAfterRelease` checked its numbers when
// written). A withdrawn decision is nobody's mark any more (`withdrawn.ts`), so it names nothing here.

import {
  AFTER_RELEASE_FIELD,
  afterReleaseNumbers,
  recordAction,
} from '@forge/contracts/record-events';
import { and, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { inIds } from '../../db/raw-sql.js';
import { rowsPerId } from '../../db/read-memo.js';
import { activityLog } from '../../db/schema-activity.js';
import { notWithdrawnSql } from './withdrawn.js';

/** The criterion numbers each issue's standing decisions record as judged after the release, by issue id. */
export async function afterReleaseOf(
  issueIds: readonly string[],
): Promise<Map<string, ReadonlySet<number>>> {
  const out = new Map<string, Set<number>>();
  if (issueIds.length === 0) return out;
  // asked by several projects' reads before a quiet point, one statement answers them all
  const rows = await rowsPerId(
    'afterReleaseDecisions',
    [...new Set(issueIds)],
    (some) =>
      db
        .select({ issueId: activityLog.issueId, payload: activityLog.payload })
        .from(activityLog)
        .where(
          and(
            inIds(activityLog.issueId, some),
            sql`${activityLog.action} = ${recordAction('decision')}`,
            sql`${activityLog.payload} -> 'fields' @> ${JSON.stringify([{ key: AFTER_RELEASE_FIELD }])}::jsonb`,
            notWithdrawnSql,
          ),
        ),
    (r) => r.issueId as string,
  );
  for (const row of rows) {
    const fields = (row.payload as { fields?: Array<{ key?: unknown; value?: unknown }> } | null)
      ?.fields;
    for (const f of fields ?? []) {
      if (f?.key !== AFTER_RELEASE_FIELD || typeof f.value !== 'string') continue;
      const numbers = afterReleaseNumbers(f.value) ?? [];
      const held = out.get(row.issueId as string) ?? new Set<number>();
      for (const n of numbers) held.add(n);
      out.set(row.issueId as string, held);
    }
  }
  return out;
}
