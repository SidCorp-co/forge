// An approval request taken back, and told at the ask where none is owed (ISS-1537, FB-903): where
// release approval is not required or its gate is not enforced a pending ask holds nothing
// (`approvals.ts:assertApprovalAllowsAttempt`), so the asker is told so when asking, and may withdraw
// it, whatever the gate, while nobody has decided it. The request row is removed and the withdrawal
// kept on the run (`metadata.approvalsWithdrawn`: who, when, why and the commit it was asked on), so
// the unique pending request frees the next ask and nothing about the withdrawal is lost.

import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pipelineRuns } from '../db/schema.js';
import { releaseApprovals } from '../db/schema-release-ledger.js';
import { notFound } from '../middleware/route-errors.js';
import { writeRunMetadata } from '../pipeline/index.js';
import { approvalRequired, gateOf } from '../project-config/index.js';
import { refuseRelease } from './refuse.js';

/**
 * What an ask is told where nothing requires the approval it asks; null where one is required and
 * enforced, so the approval it asks is the one the production acts wait on.
 */
export async function optionalAskNotice(
  projectId: string,
  runId: string,
  approvalId: string,
): Promise<string | null> {
  const [required, gate] = await Promise.all([
    approvalRequired(projectId),
    gateOf(projectId, 'release_approval'),
  ]);
  const withdraw = `POST /api/projects/${projectId}/release-batches/${runId}/approvals/${approvalId}/withdraw`;
  if (!required) {
    return `release approval is not required on this project (release.approval.required is false): this ask holds no production act and nobody has to decide it; the release waits on the master's next attempt. Take it back with ${withdraw}.`;
  }
  if (gate.mode !== 'enforce') {
    return `the release_approval gate is ${gate.mode}, not enforced, so this ask holds no production act and nobody has to decide it; the release waits on the master's next attempt. Take it back with ${withdraw}.`;
  }
  return null;
}

/** The request taken back and the record of it. */
export interface ApprovalWithdrawn {
  approvalId: string;
  runId: string;
  withdrawnBy: string;
  withdrawnAt: string;
}

/**
 * Withdraw the pending approval request `approvalId` of release run `runId`, by the person or agent
 * who asked it. Refused by name for a request nobody holds (404), one already decided
 * (`RELEASE_APPROVAL_NOT_PENDING`), and one another asked (`RELEASE_APPROVAL_WITHDRAW_NOT_REQUESTER`).
 */
export async function withdrawApproval(input: {
  projectId: string;
  runId: string;
  approvalId: string;
  userId: string;
  reason?: string | undefined;
}): Promise<ApprovalWithdrawn> {
  const { projectId, runId, approvalId, userId } = input;
  const at = new Date().toISOString();
  return db.transaction(async (tx) => {
    const [held] = await tx
      .select()
      .from(releaseApprovals)
      .where(
        and(
          eq(releaseApprovals.id, approvalId),
          eq(releaseApprovals.runId, runId),
          eq(releaseApprovals.projectId, projectId),
        ),
      )
      .for('update')
      .limit(1);
    if (!held) throw notFound(`run ${runId} holds no approval request ${approvalId}`);
    if (held.decision !== null) {
      throw refuseRelease(
        'RELEASE_APPROVAL_NOT_PENDING',
        `approval request ${approvalId} was already ${held.decision} at ${held.decidedAt?.toISOString()}; only a pending request is withdrawn`,
      );
    }
    if (held.requestedByUser !== userId) {
      throw refuseRelease(
        'RELEASE_APPROVAL_WITHDRAW_NOT_REQUESTER',
        `approval request ${approvalId} was asked by ${held.requestedByUser}, not by you: only the one who asked withdraws it`,
      );
    }
    const record = {
      approvalId,
      by: userId,
      at,
      reason: input.reason ?? null,
      requestedAt: held.requestedAt.toISOString(),
      evidenceCommit: held.evidenceCommit,
    };
    await writeRunMetadata(
      runId,
      {
        value: sql`jsonb_set(coalesce(${pipelineRuns.metadata}, '{}'::jsonb), '{approvalsWithdrawn}', coalesce(${pipelineRuns.metadata} -> 'approvalsWithdrawn', '[]'::jsonb) || ${JSON.stringify([record])}::jsonb)`,
        touch: true,
      },
      tx,
    );
    await tx
      .delete(releaseApprovals)
      .where(and(eq(releaseApprovals.id, approvalId), isNull(releaseApprovals.decision)));
    return { approvalId, runId, withdrawnBy: userId, withdrawnAt: at };
  });
}
