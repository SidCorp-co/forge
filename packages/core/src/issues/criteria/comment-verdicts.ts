// The verdicts a comment's `forge-record: verdict` fence was recorded as (`event-verdicts.ts`), read
// back from `criterion_verdicts` as a record, so the comment tree shows what was recorded and never
// what the comment's text says now (ISS-56 c11).

import { and, asc, eq, inArray } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import { criterionVerdicts, issueCriteria } from '../../db/schema-issue-criteria.js';
import type { RecordEventField } from '../record-events/store.js';

/** A comment's recorded verdicts as one `verdict` record: a block per criterion, by its number. */
export interface CommentVerdictRecord {
  readonly id: string;
  readonly kind: 'verdict';
  readonly contract: number;
  readonly fields: readonly RecordEventField[];
}

type VerdictRow = {
  id: string;
  commentId: string | null;
  n: number;
  verdict: string;
  reason: string | null;
  commitSha: string | null;
  runtimeRef: string | null;
  designWorkflowId: string | null;
  designRevision: number | null;
  contractRef: string | null;
  contractVersion: string | null;
  releaseVersion: string | null;
  storefrontEnvironment: string | null;
  judge: string | null;
  evidence: string[];
};

function blockOf(row: VerdictRow): RecordEventField[] {
  const out: RecordEventField[] = [
    { key: 'criterion', value: String(row.n) },
    { key: 'verdict', value: row.verdict },
  ];
  const add = (key: string, value: string | null) => {
    if (value !== null && value !== '') out.push({ key, value });
  };
  add('commit', row.commitSha);
  add('runtime', row.runtimeRef);
  add('environment', row.storefrontEnvironment);
  if (row.designWorkflowId !== null && row.designRevision !== null) {
    add('design', `${row.designWorkflowId} rev ${row.designRevision}`);
  }
  if (row.contractRef !== null) add('contract', `${row.contractRef}@${row.contractVersion ?? ''}`);
  add('release', row.releaseVersion);
  add('judge', row.judge);
  add('why', row.reason);
  for (const cited of row.evidence) add('evidence', cited);
  return out;
}

export async function verdictRecordsOfComments(
  issueId: string,
  commentIds: readonly string[],
  executor: Tx = db,
): Promise<Map<string, CommentVerdictRecord>> {
  const out = new Map<string, CommentVerdictRecord>();
  if (commentIds.length === 0) return out;
  const rows: VerdictRow[] = await executor
    .select({
      id: criterionVerdicts.id,
      commentId: criterionVerdicts.commentId,
      n: issueCriteria.n,
      verdict: criterionVerdicts.verdict,
      reason: criterionVerdicts.reason,
      commitSha: criterionVerdicts.commitSha,
      runtimeRef: criterionVerdicts.runtimeRef,
      designWorkflowId: criterionVerdicts.designWorkflowId,
      designRevision: criterionVerdicts.designRevision,
      contractRef: criterionVerdicts.contractRef,
      contractVersion: criterionVerdicts.contractVersion,
      releaseVersion: criterionVerdicts.releaseVersion,
      storefrontEnvironment: criterionVerdicts.storefrontEnvironment,
      judge: criterionVerdicts.judge,
      evidence: criterionVerdicts.evidence,
    })
    .from(criterionVerdicts)
    .innerJoin(issueCriteria, eq(issueCriteria.id, criterionVerdicts.criterionId))
    .where(
      and(
        eq(criterionVerdicts.issueId, issueId),
        inArray(criterionVerdicts.commentId, [...commentIds]),
      ),
    )
    .orderBy(asc(issueCriteria.n), asc(criterionVerdicts.createdAt));
  for (const row of rows) {
    if (row.commentId === null) continue;
    const held = out.get(row.commentId);
    const fields = [...(held?.fields ?? []), ...blockOf(row)];
    out.set(row.commentId, { id: held?.id ?? row.id, kind: 'verdict', contract: 1, fields });
  }
  return out;
}
