// The counts behind a project's product debt (`product-debt.ts`), read from the feedback, issue,
// requirement and workflow records. Counts only: no text is read.

import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import { and, count, eq, isNull, notInArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { feedback } from '../db/schema-feedback.js';
import { issues } from '../db/schema-issues.js';
import { requirements } from '../db/schema-requirements.js';
import { projectWorkflows, workflowBuilds } from '../db/schema-workflows.js';
import { type ProductDebt, type ProductDebtFacts, productDebtOf } from './product-debt.js';

/** Feedback past these is answered, and an issue in a terminal status is done or gone: neither is open work. */
const FEEDBACK_DONE = ['verified', 'declined'] as const;

const n = async (q: PromiseLike<{ c: number }[]>): Promise<number> => (await q)[0]?.c ?? 0;

export async function readProductDebtFacts(projectId: string): Promise<ProductDebtFacts> {
  const openFeedback = and(
    eq(feedback.projectId, projectId),
    notInArray(feedback.status, [...FEEDBACK_DONE]),
    isNull(feedback.duplicateOf),
  );
  const openIssues = and(
    eq(issues.projectId, projectId),
    notInArray(issues.status, [...ISSUE_TERMINAL_STATUSES]),
    isNull(issues.archivedAt),
  );
  const [feedbackOpen, feedbackUnlinked, issuesOpen, issuesUnlinked] = await Promise.all([
    n(db.select({ c: count() }).from(feedback).where(openFeedback)),
    n(
      db
        .select({ c: count() })
        .from(feedback)
        .where(
          and(openFeedback, isNull(feedback.requirementId), isNull(feedback.routedRequirementId)),
        ),
    ),
    n(db.select({ c: count() }).from(issues).where(openIssues)),
    n(
      db
        .select({ c: count() })
        .from(issues)
        .where(and(openIssues, isNull(issues.requirementId))),
    ),
  ]);
  const byStatus = await db
    .select({ status: requirements.status, c: count() })
    .from(requirements)
    .where(
      and(
        eq(requirements.projectId, projectId),
        notInArray(requirements.status, ['dropped', 'deferred', 'refused']),
      ),
    )
    .groupBy(requirements.status);
  const requirementsDraft = byStatus.find((r) => r.status === 'draft')?.c ?? 0;
  const requirementsAgreed = byStatus
    .filter((r) => r.status !== 'draft')
    .reduce((a, r) => a + r.c, 0);
  // touched: an open issue was linked to build the workflow after the design's last update
  const workflowsNotUpdated = await n(
    db
      .select({ c: sql<number>`count(distinct ${projectWorkflows.id})::int` })
      .from(projectWorkflows)
      .innerJoin(workflowBuilds, eq(workflowBuilds.workflowId, projectWorkflows.id))
      .innerJoin(issues, eq(issues.id, workflowBuilds.issueId))
      .where(
        and(
          eq(projectWorkflows.projectId, projectId),
          notInArray(issues.status, ['dropped']),
          sql`${workflowBuilds.linkedAt} > ${projectWorkflows.updatedAt}`,
        ),
      ),
  );
  return {
    feedbackOpen,
    feedbackUnlinked,
    issuesOpen,
    issuesUnlinked,
    requirementsDraft,
    requirementsAgreed,
    workflowsNotUpdated,
  };
}

export async function readProductDebt(projectId: string): Promise<ProductDebt> {
  return productDebtOf(await readProductDebtFacts(projectId));
}
