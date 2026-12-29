// A trace added in error, taken back while its criterion is unjudged (ISS-2355). Orvio FB-1760: the
// master traced BC-5 to the closed ISS-365 by code, read that nothing it shipped delivers BC-5, and
// could not take the line back: the lock refused the whole-list write CRITERIA_LOCKED. A line the
// traces door added is retired; a line it tied gets its own words back and traces nothing again.
// A judged line is never retracted: its verdicts were earned on it, and a supersede moves it.

import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { issues } from '../../db/schema.js';
import { criterionVerdicts, issueCriteria } from '../../db/schema-issue-criteria.js';
import { type Actor, recordActivityTx } from '../activity.js';
import { renderCriteriaText, withoutLeadTag } from './criteria-text.js';
import { type CriterionRef, criterionNamed, REWORDED } from './criterion-reword.js';
import { LOCKED_STATUSES, liveRows, lockIssue, refuseCriteria } from './store.js';

export const TRACE_RETRACTED = 'issue.criterion.trace_retracted';

export interface Retracted {
  criterionId: string;
  n: number;
  untied: boolean;
  reason: string;
}

/** Whether the traces door tied this line in place (its tie is on the line's wording history). */
async function wasTied(tx: Tx, issueId: string, criterionId: string): Promise<boolean> {
  const rows = (await tx.execute(sql`
    SELECT 1 FROM activity_log
     WHERE issue_id = ${issueId}::uuid AND action = ${REWORDED}
       AND payload ->> 'criterionId' = ${criterionId}
       AND payload ->> 'reason' LIKE 'tied to %'
     LIMIT 1`)) as unknown as unknown[];
  return rows.length > 0;
}

/**
 * Retract the trace of criterion `ref`, in the caller's transaction; null where the issue is gone.
 * Refused by name, nothing written, on a dropped issue, a line tracing nothing, or a judged line.
 */
export async function retractTraceTx(
  tx: Tx,
  args: { issueId: string; ref: CriterionRef; reason: string; actor: Actor },
): Promise<Retracted | null> {
  const issue = await lockIssue(tx, args.issueId);
  if (!issue) return null;
  if (issue.status === 'dropped') {
    throw refuseCriteria(
      'CRITERIA_LOCKED',
      'this issue is `dropped`: it delivers nothing, and its criteria stay as it was dropped with; reopen it first',
    );
  }
  const row = criterionNamed(await liveRows(tx, issue.id), args.ref);
  if (row.requirementCriterionId === null) {
    throw refuseCriteria(
      'CRITERION_RETRACT_NOT_TRACED',
      `criterion ${row.n} traces no business criterion, so there is no trace to retract; correct its wording with PATCH /api/issues/:id/criteria/${row.n}`,
    );
  }
  const judged = await tx
    .select({ id: criterionVerdicts.id })
    .from(criterionVerdicts)
    .where(eq(criterionVerdicts.criterionId, row.id));
  if (judged.length > 0) {
    const instead = LOCKED_STATUSES.has(issue.status)
      ? `where a later landed issue changed what it promised, POST /api/issues/:id/criteria/${row.n}/supersede; else reopen the issue`
      : 'change the list with PUT /api/issues/:id/criteria, which retires it with its verdicts';
    throw refuseCriteria(
      'CRITERION_RETRACT_JUDGED',
      `criterion ${row.n} holds ${judged.length} verdict(s), earned on it: a judged line is not retracted. ${instead}`,
    );
  }
  const untied = await wasTied(tx, issue.id, row.id);
  const where = and(eq(issueCriteria.id, row.id), isNull(issueCriteria.retiredAt));
  if (untied) {
    await tx
      .update(issueCriteria)
      .set({ statement: withoutLeadTag(row.statement), requirementCriterionId: null })
      .where(where);
  } else {
    await tx.update(issueCriteria).set({ retiredAt: sql`now()` }).where(where);
  }
  const text = renderCriteriaText(
    (await liveRows(tx, issue.id))
      .sort((a, b) => a.position - b.position || a.n - b.n)
      .map(({ n, statement }) => ({ n, statement })),
  );
  await tx
    .update(issues)
    .set({ acceptanceCriteria: text === '' ? null : text, updatedAt: sql`now()` })
    .where(eq(issues.id, issue.id));
  const reason = args.reason.trim();
  await recordActivityTx(tx, {
    issueId: issue.id,
    actor: args.actor,
    action: TRACE_RETRACTED,
    payload: { criterionId: row.id, n: row.n, statement: row.statement, untied, reason },
  });
  return { criterionId: row.id, n: row.n, untied, reason };
}
