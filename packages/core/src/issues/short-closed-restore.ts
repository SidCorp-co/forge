import { sql } from 'drizzle-orm';
import { backfillMarkedIn, markBackfillIn } from '../db/backfill-markers.js';
import { type Db, db } from '../db/client.js';
import { logger } from '../lib/logger.js';
import { RefusalError } from '../lib/refusal.js';
import type { TransitionActor } from './actor-agency.js';
import { transitionIssueStatus } from './apply-transition.js';
import { listCriteriaOf } from './criteria/store.js';
import { heldStandingShorts } from './fail-reopen.js';
import { postIssueNotice } from './ports.js';
import { decideRestore, REOPEN_REQUEST_PATTERN } from './short-closed-restore-decide.js';

/** The `backfill_markers` key set once every reconcile-reopened issue is decided. */
export const SHORT_CLOSED_RESTORE_KEY = 'short-closed-restore-2';

export interface ShortClosedRestoreReport {
  reopenTotal: number;
  /** Issues at `reopen` the reconcile's reopen was the last word on. */
  candidates: number;
  restored: Array<{ issueId: string; reopenEventId: string; notHeld: string[] }>;
  stayed: Array<{ issueId: string; reason: string; verdictIds: string[] }>;
  refusals: Array<{ issueId: string; reason: string }>;
  /** Candidates the restore did not decide, with why; capped at `DROPPED_CAP` (the count is `droppedTotal`). */
  dropped: Array<{ issueId: string; reason: string }>;
  droppedTotal: number;
  reopenAfter: number;
  on: string;
}

interface CandidateRow {
  id: string;
  project_id: string;
  reopen_count: number;
  admin_id: string;
  event_id: string;
  reopened_at: Date | string;
  merged: boolean;
  later_reopen_by: string[] | null;
  reopen_requests: number;
  passes_after: number;
}

type Executor = Pick<Db, 'execute' | 'transaction'>;

const RECONCILE_LEAD = 'Reopened by reconcile ISS-1989';

/**
 * Every issue at `reopen` that the boot reconcile reopened at some point in its history (not only
 * the newest transition: a later lease sweep or reopen row must not hide it), with the facts
 * `decideRestore` reads. No fact here is "silence": a comment or verdict existing disqualifies nothing.
 */
async function selectCandidates(conn: Executor): Promise<CandidateRow[]> {
  return (await conn.execute(sql`
    SELECT i.id, i.project_id, i.reopen_count, p.created_by AS admin_id,
           t.id AS event_id, t.created_at AS reopened_at,
           (i.merged_at IS NOT NULL) AS merged,
           (SELECT array_agg(DISTINCT k.actor_agency)
              FROM kernel_transitions k
             WHERE k.entity = 'issue' AND k.entity_id = i.id AND k.to_status = 'reopen'
               AND (k.created_at, k.id) > (t.created_at, t.id)
               AND k.from_status IS DISTINCT FROM 'reopen'
               AND NOT (k.reason LIKE ${`${RECONCILE_LEAD}%`} OR k.reason LIKE '%ISS-1989 reconcile%' OR k.reason LIKE '%stands judged short (verdict %), beside a release feed that counts it failing%')) AS later_reopen_by,
           (SELECT count(*)::int FROM comments m
             WHERE m.issue_id = i.id AND m.created_at >= t.created_at - interval '1 minute'
               AND m.body ~* ${REOPEN_REQUEST_PATTERN}
               AND m.body NOT LIKE ${`%${RECONCILE_LEAD}%`}
               AND m.body NOT LIKE '%stands judged short (verdict %'
               AND m.body NOT LIKE 'Put back to closed%') AS reopen_requests,
           (SELECT count(*)::int FROM criterion_verdicts v
              JOIN issue_criteria c ON c.id = v.criterion_id
             WHERE c.issue_id = i.id AND v.verdict = 'pass' AND v.created_at > t.created_at) AS passes_after
      FROM issues i
      JOIN projects p ON p.id = i.project_id
      JOIN LATERAL (SELECT k.id, k.created_at
                      FROM kernel_transitions k
                     WHERE k.entity = 'issue' AND k.entity_id = i.id AND k.to_status = 'reopen'
                       AND (k.reason LIKE ${`${RECONCILE_LEAD}%`} OR k.reason LIKE '%ISS-1989 reconcile%' OR k.reason LIKE '%stands judged short (verdict %), beside a release feed that counts it failing%')
                     ORDER BY k.created_at DESC, k.id DESC LIMIT 1) t ON true
     WHERE i.status = 'reopen'
     ORDER BY i.project_id, i.iss_seq
  `)) as unknown as CandidateRow[];
}

const DROPPED_CAP = 500;

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

export async function runShortClosedRestoreOnce(
  conn: Executor = db,
  now: Date = new Date(),
): Promise<ShortClosedRestoreReport | null> {
  if (await conn.transaction((tx) => backfillMarkedIn(tx, SHORT_CLOSED_RESTORE_KEY))) return null;
  const [total] = (await conn.execute(
    sql`SELECT count(*)::int AS n FROM issues WHERE status = 'reopen'`,
  )) as unknown as Array<{ n: number }>;
  const candidates = await selectCandidates(conn);
  const report: ShortClosedRestoreReport = {
    reopenTotal: total?.n ?? 0,
    candidates: candidates.length,
    restored: [],
    stayed: [],
    refusals: [],
    dropped: [],
    droppedTotal: 0,
    reopenAfter: 0,
    on: dayOf(now),
  };
  const byIssue = candidates.length
    ? await listCriteriaOf(
        db,
        candidates.map((c) => c.id),
        true,
      )
    : new Map();
  for (const row of candidates) {
    const live = byIssue.get(row.id) ?? [];
    const newest = live.flatMap((c: { latest?: { id: string; verdict: string } | null }) =>
      c.latest ? [c.latest] : [],
    );
    const shorts = newest.filter((v: { verdict: string }) => v.verdict === 'short');
    const fails = newest.filter((v: { verdict: string }) => v.verdict === 'fail');
    const held = await heldStandingShorts(
      shorts.map((v: { id: string }) => v.id),
      conn,
    );
    const decision = decideRestore({
      merged: row.merged,
      standingFails: fails.length,
      heldShorts: held.size,
      laterReopenBy: row.later_reopen_by ?? [],
      reopenRequests: row.reopen_requests,
      passesAfterReopen: row.passes_after,
    });
    if (decision.kind === 'drop') {
      report.droppedTotal += 1;
      if (report.dropped.length < DROPPED_CAP)
        report.dropped.push({ issueId: row.id, reason: decision.reason });
      continue;
    }
    if (decision.kind === 'stay') {
      report.stayed.push({
        issueId: row.id,
        reason: decision.reason,
        verdictIds: [...fails.map((v: { id: string }) => v.id), ...held],
      });
      continue;
    }
    const notHeld = shorts.map((v: { id: string }) => v.id);
    const reopenedAt = new Date(row.reopened_at);
    const why = `Put back to closed on ${report.on}: the boot reconcile ISS-1989 reopened it (event ${row.event_id}, ${dayOf(reopenedAt)}) on ${
      notHeld.length > 0
        ? `short verdict ${notHeld.join(', ')}, none newest at a commit or release build the project holds`
        : 'no standing fail or short at all'
    }, and no fail, held short, later reopen or reopen request stands`;
    const actor: TransitionActor = { type: 'user', id: row.admin_id, agency: 'agent' };
    try {
      await transitionIssueStatus(
        {
          id: row.id,
          projectId: row.project_id,
          status: 'reopen',
          reopenCount: row.reopen_count,
        },
        'closed',
        actor,
        { reason: why, transitionReason: why, undo: 'reopen' },
      );
      await postIssueNotice({ issueId: row.id, authorId: row.admin_id, body: `${why}.` });
      report.restored.push({ issueId: row.id, reopenEventId: row.event_id, notHeld });
      logger.info(
        { issueId: row.id, reopenEventId: row.event_id, notHeld },
        'boot: a reconcile-reopened issue was put back to closed',
      );
    } catch (err) {
      if (!(err instanceof RefusalError)) throw err;
      const [r] = err.refusals;
      report.refusals.push({
        issueId: row.id,
        reason: `${r?.code ?? err.fallbackCode}: ${r?.detail ?? err.message}`,
      });
    }
  }
  report.reopenAfter = report.reopenTotal - report.restored.length;
  if (report.refusals.length === 0) {
    await conn.transaction((tx) => markBackfillIn(tx, SHORT_CLOSED_RESTORE_KEY, report));
  }
  return report;
}
