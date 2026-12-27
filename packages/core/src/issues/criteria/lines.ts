import { and, asc, isNull } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { flatRows } from '../../db/flat-rows.js';
import { inIds } from '../../db/raw-sql.js';
import { memoizedPerId } from '../../db/read-memo.js';
import { issueCriteria } from '../../db/schema-issue-criteria.js';
import type { CriterionWithVerdict } from './store.js';

/** A live criterion with none of its verdicts read. */
export type CriterionLine = Omit<CriterionWithVerdict, 'latest'>;

/** Each issue's live criteria in order, for a reader that holds every verdict and takes the latest from them. */
export async function criteriaLinesOf(
  issueIds: readonly string[],
): Promise<Map<string, CriterionLine[]>> {
  const held = await memoizedPerId('criteriaLines', issueIds, async (some) => {
    const out = new Map<string, CriterionLine[]>(some.map((id) => [id, []]));
    const fields = {
      issueId: issueCriteria.issueId,
      id: issueCriteria.id,
      n: issueCriteria.n,
      statement: issueCriteria.statement,
      title: issueCriteria.title,
      position: issueCriteria.position,
      requirementCriterionId: issueCriteria.requirementCriterionId,
    };
    const rows = await flatRows(
      fields,
      db
        .select(fields)
        .from(issueCriteria)
        .where(and(inIds(issueCriteria.issueId, some), isNull(issueCriteria.retiredAt)))
        .orderBy(asc(issueCriteria.issueId), asc(issueCriteria.position), asc(issueCriteria.n)),
    );
    for (const { issueId, ...line } of rows) out.get(issueId)?.push(line);
    return out;
  });
  return new Map(issueIds.map((id) => [id, held.get(id) ?? []]));
}

/** Which of `issueIds` hold a live criterion: all a reader asking only that reads (ISS-2304). */
export async function issuesHoldingCriteria(issueIds: readonly string[]): Promise<Set<string>> {
  const held = await memoizedPerId('issuesHoldingCriteria', issueIds, async (some) => {
    const rows = await db
      .selectDistinct({ issueId: issueCriteria.issueId })
      .from(issueCriteria)
      .where(and(inIds(issueCriteria.issueId, some), isNull(issueCriteria.retiredAt)));
    return new Map(rows.map((r) => [r.issueId, true]));
  });
  return new Set(held.keys());
}
