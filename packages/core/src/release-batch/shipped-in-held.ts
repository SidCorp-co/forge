// A shipped-in record is refused where the release it names cannot hold the issue (ISS-2132): the
// same two reads `issues/release-evidence.ts:holdsWorkSql` ends on, asked before anything is written.
// Without it the record answered 201 and closed the issue into a release that read it as holding
// nothing, so the issue stayed on the roster, its agent recorded it again, and the sweep cut it again.

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { leftClosedAfterSql } from '../issues/index.js';
import { refuseRelease } from './refuse.js';
import type { ShippingRelease } from './shipped-in.js';

/** Refuses by name a release the issue's own history says carried none of its current work. */
export async function refuseNotHeld(
  row: { id: string; issSeq: number },
  release: ShippingRelease,
): Promise<void> {
  const [read] = (await db.execute(sql`
    SELECT coalesce((r.release_roster -> 'rosterSuperseded') @> to_jsonb(${row.id}::text), false) AS superseded,
           ${leftClosedAfterSql(sql`${row.id}`, sql`r.release_released_at`)} AS withdrawn
      FROM pipeline_runs r WHERE r.id = ${release.runId}`)) as unknown as Array<{
    superseded: boolean;
    withdrawn: boolean;
  }>;
  if (read?.withdrawn) {
    throw refuseRelease(
      'RELEASE_SHIPPED_IN_NOT_HELD',
      `ISS-${row.issSeq} left \`closed\` after ${release.version} shipped and did not come straight back from \`reopen\`, so ${release.version} shipped work that reopen rejected and holds none of it: recording it there would leave it waiting for a release. Name a release cut after the rework, or \`version: null\` where none holds it.`,
      '/version',
    );
  }
  if (read?.superseded) {
    throw refuseRelease(
      'RELEASE_SHIPPED_IN_NOT_HELD',
      `A shipped-in correction moved ISS-${row.issSeq} off ${release.version}, which therefore holds none of it. Name the release the correction moved it to, or \`version: null\`.`,
      '/version',
    );
  }
}
