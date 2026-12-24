// ISS-2144 c2: the boot reconcile of ISS-1989 (`short-closed-reconcile.ts`) reopened closed issues on
// any short, held or not; the held rule (`fail-reopen.ts:heldStandingShorts`) says most of those shorts
// were no regression evidence. Once, at boot, each issue still at `reopen` whose LATEST move is that
// reconcile's reopen, with nobody having touched it since (no comment, no verdict) and no newest fail or
// held short standing, goes back to `closed`. `served_ancestry` is read here, in the held rule's own SQL:
// the API cannot read it.
//
// The write is the issue machine's own undo act (`transitionIssueStatus(..., { undo: 'reopen' })`, the
// `reopen → closed` edge of a wrongful reopen: `undo-guard.ts:undoFault`), so the move is a
// `kernel_transitions` row, an `issue.statusChanged` activity and the machine's undo notice, with the merge
// mark and release notes kept. Its holder guard passes for a caller holding `project.admin`, so the actor is
// the project's creator. A row the machine refuses (not that actor's to move, archived, a running release)
// is refused by name and the marker stays unset, so the next boot names it again; none is skipped silently.
// A restored issue is no longer at `reopen`, so a second run changes nothing.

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

/** The `backfill_markers` key set once every reconcile-reopened issue is decided. */
export const SHORT_CLOSED_RESTORE_KEY = 'short-closed-restore';

export interface ShortClosedRestoreReport {
  /** Issues at `reopen` when the run began. */
  reopenTotal: number;
  /** Issues at `reopen` the reconcile's reopen was the last word on. */
  candidates: number;
  /** Put back to `closed`, each with the verdicts found not held and the reopen event it undid. */
  restored: Array<{ issueId: string; reopenEventId: string; notHeld: string[] }>;
  /** Left at `reopen`, each with why and the verdicts that hold it. */
  stayed: Array<{ issueId: string; reason: string; verdictIds: string[] }>;
  /** Not moved because the machine refused; the marker stays unset while any is. */
  refusals: Array<{ issueId: string; reason: string }>;
  /** `reopenTotal` less `restored`: the reopen count after this run. */
  reopenAfter: number;
  /** The date the run read, YYYY-MM-DD. */
  on: string;
}

interface CandidateRow {
  id: string;
  project_id: string;
  reopen_count: number;
  admin_id: string;
  event_id: string;
  reopened_at: Date | string;
}

type Executor = Pick<Db, 'execute' | 'transaction'>;

const RECONCILE_LEAD = 'Reopened by reconcile ISS-1989';

/** The issues whose newest move is the reconcile's reopen and that nobody has touched since. */
async function selectCandidates(conn: Executor): Promise<CandidateRow[]> {
  return (await conn.execute(sql`
    SELECT i.id, i.project_id, i.reopen_count, p.created_by AS admin_id,
           t.id AS event_id, t.created_at AS reopened_at
      FROM issues i
      JOIN projects p ON p.id = i.project_id
      JOIN LATERAL (SELECT k.id, k.from_status, k.to_status, k.reason, k.created_at
                      FROM kernel_transitions k
                     WHERE k.entity = 'issue' AND k.entity_id = i.id
                     ORDER BY k.created_at DESC, k.id DESC LIMIT 1) t ON true
     WHERE i.status = 'reopen'
       AND t.to_status = 'reopen' AND t.from_status = 'closed'
       AND (t.reason LIKE ${`${RECONCILE_LEAD}%`}
            OR t.reason LIKE '%ISS-1989 reconcile%'
            OR t.reason LIKE '%stands judged short (verdict %), beside a release feed that counts it failing%')
       AND NOT EXISTS (SELECT 1 FROM comments m
                        WHERE m.issue_id = i.id AND m.created_at >= t.created_at - interval '1 minute'
                          AND m.body NOT LIKE ${`%${RECONCILE_LEAD}%`}
                          AND m.body NOT LIKE '%stands judged short (verdict %')
       AND NOT EXISTS (SELECT 1 FROM criterion_verdicts v
                         JOIN issue_criteria c ON c.id = v.criterion_id
                        WHERE c.issue_id = i.id AND v.created_at > t.created_at)
     ORDER BY i.project_id, i.iss_seq
  `)) as unknown as CandidateRow[];
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Put the reconcile's wrongful reopens back to `closed`, once; null where it already ran to completion. */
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
    if (fails.length > 0 || held.size > 0) {
      report.stayed.push({
        issueId: row.id,
        reason: fails.length > 0 ? 'a newest fail stands' : 'a short stands at a held commit',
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
    }, and nobody has touched it since`;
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
