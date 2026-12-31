// The counts behind product debt; each group's condition is written once, for its count and its list.

import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import { DESIGN_UNCHANGED_FIELD } from '@forge/contracts/product-debt';
import { recordAction } from '@forge/contracts/record-events';
import { AGREED_STATUSES } from '@forge/contracts/requirements';
import { and, count, eq, isNull, notInArray, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { feedback, feedbackRouteIssues } from '../db/schema-feedback.js';
import { issues } from '../db/schema-issues.js';
import { requirements } from '../db/schema-requirements.js';
import { type ProductDebt, type ProductDebtFacts, productDebtOf } from './product-debt.js';

/** Feedback past these is answered, and an issue in a terminal status is done or gone: neither is open work. */
const FEEDBACK_DONE = ['verified', 'declined'] as const;

export const openFeedback = (projectId: string): SQL =>
  and(
    eq(feedback.projectId, projectId),
    notInArray(feedback.status, [...FEEDBACK_DONE]),
    isNull(feedback.duplicateOf),
  ) as SQL;

export const feedbackIssueIds = sql`(SELECT ${feedback.issueId} UNION SELECT ${feedbackRouteIssues.issueId} FROM ${feedbackRouteIssues} WHERE ${feedbackRouteIssues.feedbackId} = ${feedback.id})`;

const issueDeliversAgreed = sql`EXISTS (SELECT 1 FROM ${issues} JOIN ${requirements} ON ${requirements.id} = ${issues.requirementId}
  WHERE ${issues.id} IN ${feedbackIssueIds} AND ${issues.status} <> 'dropped'
    AND ${requirements.status} IN (${sql.join(
      AGREED_STATUSES.map((s) => sql`${s}`),
      sql`, `,
    )}))`;

// Feedback carried only by issues marked not user-visible leaves the count as those issues do (FB-1885).
const carriedUnseen = sql`(EXISTS (SELECT 1 FROM ${issues} WHERE ${issues.id} IN ${feedbackIssueIds}
    AND ${issues.status} <> 'dropped' AND ${issues.userVisible} = false)
  AND NOT EXISTS (SELECT 1 FROM ${issues} WHERE ${issues.id} IN ${feedbackIssueIds}
    AND ${issues.status} <> 'dropped' AND ${issues.userVisible} IS DISTINCT FROM false))`;

export const unlinkedFeedback = (projectId: string): SQL =>
  and(
    openFeedback(projectId),
    isNull(feedback.requirementId),
    isNull(feedback.routedRequirementId),
    sql`NOT ${issueDeliversAgreed}`,
    sql`NOT ${carriedUnseen}`,
  ) as SQL;

export const openIssues = (projectId: string): SQL =>
  and(
    eq(issues.projectId, projectId),
    notInArray(issues.status, [...ISSUE_TERMINAL_STATUSES]),
    isNull(issues.archivedAt),
  ) as SQL;

export const unlinkedIssues = (projectId: string): SQL =>
  and(
    openIssues(projectId),
    isNull(issues.requirementId),
    sql`${issues.userVisible} IS DISTINCT FROM false`,
  ) as SQL;

export const draftRequirements = (projectId: string): SQL =>
  and(eq(requirements.projectId, projectId), eq(requirements.status, 'draft')) as SQL;

// A landed issue a design was not drawn for (FB-1653): a build linked after it landed, or one of a linked
// requirement, unless the issue's record says it changed none of the design's steps (ISS-2289 c90).
export const staleTouches = (projectId: string): SQL => sql`
  SELECT t.workflow_id, t.issue_id, t.via, t.requirement_id, t.linked_at, t.merged_at
  FROM (
    SELECT wb.workflow_id, i.id AS issue_id, 'build' AS via, NULL::uuid AS requirement_id,
           wb.linked_at, i.merged_at
    FROM workflow_builds wb JOIN issues i ON i.id = wb.issue_id
    WHERE wb.project_id = ${projectId}::uuid AND i.merged_at IS NOT NULL
      AND i.status <> 'dropped' AND wb.linked_at > i.merged_at
    UNION ALL
    SELECT rw.workflow_id, i.id, 'requirement', i.requirement_id, rw.linked_at, i.merged_at
    FROM issues i JOIN requirement_workflows rw ON rw.requirement_id = i.requirement_id
    WHERE i.project_id = ${projectId}::uuid AND i.merged_at IS NOT NULL AND i.status <> 'dropped'
      AND NOT EXISTS (SELECT 1 FROM workflow_builds b WHERE b.issue_id = i.id)
      AND NOT EXISTS (SELECT 1 FROM project_workflow_designs d
                      WHERE d.workflow_id = rw.workflow_id AND d.design_issue_id = i.id)
  ) t
  JOIN project_workflows w ON w.id = t.workflow_id AND w.project_id = ${projectId}::uuid
  WHERE t.merged_at > w.updated_at
    AND NOT EXISTS (SELECT 1 FROM activity_log a
                    WHERE a.issue_id = t.issue_id AND a.action = ${recordAction('decision')}
                      AND a.payload->>'writer' = 'core'
                      AND a.payload->'fields' @> jsonb_build_array(jsonb_build_object(
                            'key', ${DESIGN_UNCHANGED_FIELD}::text, 'value', t.workflow_id::text)))`;

const n = async (q: PromiseLike<{ c: number }[]>): Promise<number> => (await q)[0]?.c ?? 0;

export async function readProductDebtFacts(projectId: string): Promise<ProductDebtFacts> {
  const [feedbackOpen, feedbackUnlinked, issuesOpen, issuesUnlinked, requirementsDraft] =
    await Promise.all([
      n(db.select({ c: count() }).from(feedback).where(openFeedback(projectId))),
      n(db.select({ c: count() }).from(feedback).where(unlinkedFeedback(projectId))),
      n(db.select({ c: count() }).from(issues).where(openIssues(projectId))),
      n(db.select({ c: count() }).from(issues).where(unlinkedIssues(projectId))),
      n(db.select({ c: count() }).from(requirements).where(draftRequirements(projectId))),
    ]);
  const requirementsAgreed = await n(
    db
      .select({ c: count() })
      .from(requirements)
      .where(
        and(
          eq(requirements.projectId, projectId),
          notInArray(requirements.status, ['draft', 'dropped', 'deferred', 'refused']),
        ),
      ),
  );
  const [stale] = (await db.execute(
    sql`SELECT count(DISTINCT s.workflow_id)::int AS c FROM (${staleTouches(projectId)}) s`,
  )) as unknown as Array<{ c: number }>;
  return {
    feedbackOpen,
    feedbackUnlinked,
    issuesOpen,
    issuesUnlinked,
    requirementsDraft,
    requirementsAgreed,
    workflowsNotUpdated: stale?.c ?? 0,
  };
}

export async function readProductDebt(projectId: string): Promise<ProductDebt> {
  return productDebtOf(await readProductDebtFacts(projectId));
}
