// A criterion a close moved out reads as moved to where it went, never as passed (ISS-2093 c9).

import { sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { acceptedMissedOf, acceptedMissedSaid } from '../close-accepted-missed.js';
import { issueDisplayIds } from '../display-ids.js';
import { SUPERSEDED, supersededVerdictDetail } from './supersede.js';

export type MovedTo =
  | { issue: string; criterion: number }
  | { requirement: string; criterion: string | null };

export interface MovedCriterionRead {
  n: number;
  to: MovedTo;
}

export async function movedOf(
  executor: Pick<Tx, 'execute'>,
  issueId: string,
): Promise<Map<string, MovedCriterionRead>> {
  const rows = (await executor.execute(sql`
    SELECT c.id, c.n, d.issue_id AS dest_issue_id, d.n AS dest_n, r.req_seq, rc.code
      FROM issue_criteria c
      LEFT JOIN issue_criteria d ON d.id = c.moved_to_criterion_id
      LEFT JOIN requirements r ON r.id = c.moved_to_requirement_id
      LEFT JOIN requirement_criteria rc ON rc.id = c.requirement_criterion_id
     WHERE c.issue_id = ${issueId}::uuid AND c.retired_at IS NOT NULL
       AND (c.moved_to_criterion_id IS NOT NULL OR c.moved_to_requirement_id IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM activity_log a
                        WHERE a.issue_id = c.issue_id AND a.action = ${SUPERSEDED}
                          AND a.payload ->> 'criterionId' = c.id::text)
     ORDER BY c.retired_at, c.id`)) as unknown as Array<{
    id: string;
    n: number;
    dest_issue_id: string | null;
    dest_n: number | null;
    req_seq: number | null;
    code: string | null;
  }>;
  const keys = await issueDisplayIds(
    rows.flatMap((r) => (r.dest_issue_id ? [r.dest_issue_id] : [])),
  );
  return new Map(
    rows.map((r) => [
      r.id,
      {
        n: r.n,
        to: r.dest_issue_id
          ? { issue: keys.get(r.dest_issue_id) ?? r.dest_issue_id, criterion: Number(r.dest_n) }
          : { requirement: `REQ-${r.req_seq}`, criterion: r.code },
      },
    ]),
  );
}

export function movedSaid({ n, to }: MovedCriterionRead): string {
  const where =
    'issue' in to
      ? `${to.issue} criterion ${to.criterion}`
      : `${to.requirement}${to.criterion ? ` ${to.criterion}` : ''}`;
  return `criterion ${n} moved to ${where}: it is judged there, and reads as moved here, never passed`;
}

export async function goneNumberSaid(
  executor: Pick<Tx, 'execute'>,
  issueId: string,
  n: number,
): Promise<string | null> {
  const superseded = await supersededVerdictDetail(executor, issueId, n);
  if (superseded) return superseded;
  const hit = [...(await movedOf(executor, issueId)).values()].reverse().find((m) => m.n === n);
  if (hit) return `${movedSaid(hit)}.`;
  const missed = [...(await acceptedMissedOf(executor, issueId)).values()].find((m) => m.n === n);
  return missed ? `${acceptedMissedSaid(missed)}.` : null;
}
