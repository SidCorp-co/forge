// ISS-1989 c1: an issue closed before a short reopened a closed issue (`fail-reopen.ts:reopenOnFail`)
// still reads `closed`, while the release feed counts that short as failing
// (`release-batch/release-criteria-totals.ts:judgedUnmet`). Once, at boot, each such issue goes
// back to `reopen` through the issue machine, as a short written now would send it. The rule is the
// close guard's (`close-live-unmet.ts:liveUnmetFault`) read the feed's way (`listCriteriaOf` judged:
// a close's own pass never covers a judge's short): a live criterion, not a `code_property`, whose
// newest verdict is a `short` recorded after the issue's latest reopen. Every move is logged by its
// issue and criterion; a row the machine refuses (a running release claims it, it is archived) is
// refused by name and the marker stays unset, so the next boot names it again. A reopened issue is no
// longer `closed`, so a second run changes nothing.

import { sql } from 'drizzle-orm';
import { backfillMarkedIn, markBackfillIn } from '../db/backfill-markers.js';
import { type Db, db } from '../db/client.js';
import { RefusalError } from '../lib/refusal.js';
import type { TransitionActor } from './actor-agency.js';
import { listCriteriaOf } from './criteria/store.js';
import { criterionRoutesOf } from './design-record.js';
import { heldStandingShorts, moveToReopen } from './fail-reopen.js';
import { reopenedAtOf } from './release-evidence.js';

/** The `backfill_markers` key set once every closed issue with a standing short is reopened. */
export const SHORT_CLOSED_RECONCILE_KEY = 'short-closed-reconcile';

export interface ShortClosedReport {
  /** The issues moved to `reopen`, each with the criteria whose short stood. */
  reopened: Array<{ issueId: string; criteria: number[] }>;
  /** Issues that could not be moved, each named; the marker stays unset while any is. */
  refusals: Array<{ issueId: string; reason: string }>;
}

interface ClosedRow {
  id: string;
  project_id: string;
  reopen_count: number;
  created_by_id: string;
}

type Executor = Pick<Db, 'execute' | 'transaction'>;

/** Every short that is the newest verdict of a live criterion on a closed issue. */
async function selectNewestShortIds(conn: Executor): Promise<string[]> {
  const rows = (await conn.execute(sql`
    SELECT v.id FROM criterion_verdicts v
      JOIN issue_criteria c ON c.id = v.criterion_id AND c.retired_at IS NULL
      JOIN issues i ON i.id = c.issue_id AND i.status = 'closed'
     WHERE v.verdict = 'short'
       AND NOT EXISTS (SELECT 1 FROM criterion_verdicts n WHERE n.criterion_id = v.criterion_id
                        AND (n.created_at, n.id) > (v.created_at, v.id))
  `)) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

/** Reopen the closed issues a short stands against, once; null where it already ran to completion. */
export async function runShortClosedReconcileOnce(
  conn: Executor = db,
): Promise<ShortClosedReport | null> {
  if (await conn.transaction((tx) => backfillMarkedIn(tx, SHORT_CLOSED_RECONCILE_KEY))) return null;
  const report: ShortClosedReport = { reopened: [], refusals: [] };
  const closed = (await conn.execute(sql`
    SELECT i.id, i.project_id, i.reopen_count, i.created_by_id
      FROM issues i
     WHERE i.status = 'closed'
       AND EXISTS (SELECT 1 FROM issue_criteria c
                    JOIN criterion_verdicts v ON v.criterion_id = c.id
                   WHERE c.issue_id = i.id AND c.retired_at IS NULL AND v.verdict = 'short')
     ORDER BY i.project_id, i.iss_seq
  `)) as unknown as ClosedRow[];
  // ISS-2144: only a short that is the newest of its criterion at a held commit or release build
  // stands (`fail-reopen.ts:heldStandingShorts`), so an unset marker never reopens a put-back issue
  const shortIds = await selectNewestShortIds(conn);
  const standing = await heldStandingShorts(shortIds, conn);
  if (closed.length > 0) {
    const ids = closed.map((r) => r.id);
    const byIssue = await listCriteriaOf(db, ids, true);
    const reopenedAt = await reopenedAtOf(db, ids);
    for (const row of closed) {
      const live = byIssue.get(row.id) ?? [];
      const routes = await criterionRoutesOf(
        live.map((c) => c.id),
        db,
      );
      const since = reopenedAt.get(row.id)?.getTime();
      const shorts = live.filter(
        (c) =>
          routes.get(c.id)?.class !== 'code_property' &&
          c.latest?.verdict === 'short' &&
          standing.has(c.latest.id) &&
          (since === undefined || new Date(c.latest.createdAt ?? 0).getTime() > since),
      );
      const first = shorts[0]?.latest;
      if (!first) continue;
      const n = shorts.map((c) => c.n);
      const actor: TransitionActor = { type: 'user', id: row.created_by_id, agency: 'agent' };
      try {
        await moveToReopen(
          {
            id: row.id,
            projectId: row.project_id,
            status: 'closed',
            reopenCount: row.reopen_count,
          },
          actor,
          `criterion ${n.join(', ')} stands judged short (verdict ${first.id}), beside a release feed that counts it failing`,
          { kind: 'reconcile', id: 'ISS-1989' },
          'A short on a closed issue reopens the issue that owns the work, as a fail does',
        );
        report.reopened.push({ issueId: row.id, criteria: n });
      } catch (err) {
        if (!(err instanceof RefusalError)) throw err;
        const [r] = err.refusals;
        report.refusals.push({
          issueId: row.id,
          reason: `${r?.code ?? err.fallbackCode}: ${r?.detail ?? err.message}`,
        });
      }
    }
  }
  if (report.refusals.length === 0) {
    await conn.transaction((tx) => markBackfillIn(tx, SHORT_CLOSED_RECONCILE_KEY, report));
  }
  return report;
}
