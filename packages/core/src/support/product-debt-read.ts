// The counts behind a project's product debt (`product-debt.ts`), and the items they count
// (`product-debt-list.ts`), read from the feedback, issue, requirement and workflow records. Each
// group's condition is written once here, so a count and its list cannot drift apart (ISS-2336).

import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import { and, count, eq, isNull, notInArray, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { feedback } from '../db/schema-feedback.js';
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

export const unlinkedFeedback = (projectId: string): SQL =>
  and(
    openFeedback(projectId),
    isNull(feedback.requirementId),
    isNull(feedback.routedRequirementId),
  ) as SQL;

export const openIssues = (projectId: string): SQL =>
  and(
    eq(issues.projectId, projectId),
    notInArray(issues.status, [...ISSUE_TERMINAL_STATUSES]),
    isNull(issues.archivedAt),
  ) as SQL;

/** An issue marked not user-visible needs no requirement (REQ-137 BC-1): unmarked still counts. */
export const unlinkedIssues = (projectId: string): SQL =>
  and(
    openIssues(projectId),
    isNull(issues.requirementId),
    sql`${issues.userVisible} IS DISTINCT FROM false`,
  ) as SQL;

export const draftRequirements = (projectId: string): SQL =>
  and(eq(requirements.projectId, projectId), eq(requirements.status, 'draft')) as SQL;

/**
 * Each landed issue that changed a design's flow after the design's last update (FB-1653), one row
 * per design and issue. An issue changes the flows it was not drawn into: one linked as a build after
 * it landed, or one delivering a requirement the design is linked to, with no build link and not the
 * issue a revision of the design was drawn under. A build linked before its landing built the design
 * as it stood (the workflow-design guide's order), so it counts nowhere; whether the code still
 * matches is the design's health, not debt.
 */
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
  WHERE t.merged_at > w.updated_at`;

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
