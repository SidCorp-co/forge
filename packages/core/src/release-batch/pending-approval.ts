// The request a release waits on, as an approver reaches it: its id and decision door (FB-1537).

import type { ReleasePendingApproval } from '@forge/contracts/releases';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { releaseApprovals } from '../db/schema-release-ledger.js';

export const approvalDecisionPath = (projectId: string, runId: string, approvalId: string) =>
  `POST /api/projects/${projectId}/release-batches/${runId}/approvals/${approvalId}/decision`;

export function pendingApprovalOf(
  projectId: string,
  approvals: readonly { id: string; runId: string; decision: string | null }[],
): ReleasePendingApproval | null {
  const pending = approvals.find((a) => a.decision === null);
  return pending
    ? {
        approvalId: pending.id,
        decide: approvalDecisionPath(projectId, pending.runId, pending.id),
      }
    : null;
}

export async function pendingApprovalOfRun(
  projectId: string,
  runId: string,
): Promise<ReleasePendingApproval | null> {
  const rows = await db
    .select({
      id: releaseApprovals.id,
      runId: releaseApprovals.runId,
      decision: releaseApprovals.decision,
    })
    .from(releaseApprovals)
    .where(
      and(
        eq(releaseApprovals.projectId, projectId),
        eq(releaseApprovals.runId, runId),
        isNull(releaseApprovals.decision),
      ),
    )
    .limit(1);
  return pendingApprovalOf(projectId, rows);
}
