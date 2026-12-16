/**
 * Unblocked work that sat (REQ-130 BC-1): a live issue nothing blocks and no person owes an answer
 * on, with no status move and no comment for 12 hours, is stale on its project, with the hours and
 * who holds it. One read answers three callers: the project's stale list, the master's owed line at
 * 12 hours (`masters/owed-stale.ts`) and the owner's one line per issue at 24
 * (`stale-owner-sweep.ts`), so none computes its own clock.
 *
 * Beside the standing's due (`lib/standing-times.ts:withTimes`, working days per act class), not in
 * place of it: that due dates the NEXT ACT of a wait, and a run holding an issue has none; this
 * clock reads only silence, whoever holds the issue. It moves no status and takes no step for an
 * agent: it names the issue and the hours, and the master decides.
 */

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { blockedByUnsettledSql } from './blocked-by.js';
import { activeIssuePrefix } from './issue-prefix-read.js';
import { holdsOpenHumanQuestion } from './ports.js';

/** Hours of silence after which the project's master is nudged (REQ-130 BC-2). */
export const STALE_MASTER_HOURS = 12;
/** Hours of silence after which the owner is told, one line per issue (REQ-130 BC-2). */
export const STALE_OWNER_HOURS = 24;

/** The statuses whose next move is a master's or a run's: a park, `draft` and a landed issue wait on others. */
const WORKING_STATUSES = ['open', 'reopen', 'in_progress', 'approved', 'needs_info'] as const;

/** Who holds a stale issue: the run whose lease it is, else the project's master. */
export type StaleHolder = { kind: 'run'; label: string } | { kind: 'master'; label: string };

export interface StaleIssue {
  projectId: string;
  issueId: string;
  key: string;
  title: string;
  status: string;
  /** ISO 8601: the later of its last status move and its last comment, else its filing. */
  lastActivityAt: string;
  /** Whole hours since `lastActivityAt`. */
  hours: number;
  holder: StaleHolder;
  /** Who is told next: the master from 12 hours, the owner from 24. */
  stage: 'master' | 'owner';
}

type Row = {
  id: string;
  project_id: string;
  iss_seq: number;
  title: string;
  status: string;
  last_at: Date | string;
  lease_device: string | null;
};

/**
 * The stale issues of one project (every project where `projectId` is null), longest silent first. An issue a live `blocks` edge holds, one a
 * person owes an answer on (an open human question) and one parked `on_hold` is never stale: each
 * names who it waits on already. A `needs_info` park nobody owes (a resource the master gets) is.
 */
export async function staleIssuesOf(
  projectId: string | null,
  now: Date = new Date(),
  atLeastHours: number = STALE_MASTER_HOURS,
): Promise<StaleIssue[]> {
  const statuses = sql.join(
    WORKING_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  );
  const cutoff = new Date(now.getTime() - atLeastHours * 3_600_000);
  const rows = (await db.execute(sql`
    SELECT i.id, i.project_id, i.iss_seq, i.title, i.status, a.last_at,
           (SELECT d.name FROM issue_leases l JOIN devices d ON d.id = l.device_id
             WHERE l.project_id = i.project_id AND l.issue_key = 'ISS-' || i.iss_seq LIMIT 1) AS lease_device
      FROM issues i
      CROSS JOIN LATERAL (SELECT GREATEST(
          i.created_at,
          COALESCE((SELECT max(k.created_at) FROM kernel_transitions k
                     WHERE k.entity = 'issue' AND k.entity_id = i.id), i.created_at),
          COALESCE((SELECT max(c.created_at) FROM comments c WHERE c.issue_id = i.id), i.created_at)
        ) AS last_at) a
      JOIN projects p ON p.id = i.project_id AND p.archived_at IS NULL
     WHERE ${projectId === null ? sql`true` : sql`i.project_id = ${projectId}::uuid`}
       AND i.archived_at IS NULL
       AND i.status IN (${statuses})
       AND a.last_at <= ${cutoff.toISOString()}::timestamptz
       AND NOT ${holdsOpenHumanQuestion(sql`i.id`)}
       AND NOT ${blockedByUnsettledSql({ issueId: sql`i.id`, projectId: sql`i.project_id` })}
     ORDER BY a.last_at, i.id
  `)) as unknown as Row[];
  if (rows.length === 0) return [];
  const prefixes = new Map<string, string | null>();
  for (const id of new Set(rows.map((r) => r.project_id))) {
    prefixes.set(id, await activeIssuePrefix(id));
  }
  return rows.map((r) => {
    const at = new Date(r.last_at);
    const hours = Math.floor((now.getTime() - at.getTime()) / 3_600_000);
    return {
      projectId: r.project_id,
      issueId: r.id,
      key: formatIssueRef(prefixes.get(r.project_id) ?? null, r.iss_seq),
      title: r.title,
      status: r.status,
      lastActivityAt: at.toISOString(),
      hours,
      holder: r.lease_device
        ? { kind: 'run', label: r.lease_device }
        : { kind: 'master', label: 'the project master' },
      stage: hours >= STALE_OWNER_HOURS ? 'owner' : 'master',
    };
  });
}
