import type { MergedHead } from '@forge/contracts/landing-artifacts';
import type { MergeStampVia, OutboxActor } from '@forge/contracts/outbox-events';
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { issues } from '../db/schema.js';
import { emitEvent } from '../outbox/index.js';
import { keptMergedHead } from './merge-mark-kind.js';
import type { MergeRecord, MergeRecordExecutor } from './merge-record.js';

export const STAMP_FIELDS = ['mergedAt', 'mergedCommitSha', 'mergedLanding', 'mergedArtifacts'];
export const OBSERVED_FIELDS = [...STAMP_FIELDS, 'mergedTarget', 'mergedHead'];

export const stampColumns = {
  mergedAt: issues.mergedAt,
  mergedCommitSha: issues.mergedCommitSha,
  mergedLanding: issues.mergedLanding,
  mergedArtifacts: issues.mergedArtifacts,
};

export const observedColumns = {
  ...stampColumns,
  mergedTarget: issues.mergedTarget,
  mergedHead: issues.mergedHead,
};

export async function readBack(
  executor: MergeRecordExecutor,
  issueId: string,
): Promise<Omit<MergeRecord, 'wrote'>> {
  const [row] = await executor
    .select({
      mergedAt: issues.mergedAt,
      mergedCommitSha: issues.mergedCommitSha,
      mergedLanding: issues.mergedLanding,
      mergedArtifacts: issues.mergedArtifacts,
      mergedTarget: issues.mergedTarget,
    })
    .from(issues)
    .where(eq(issues.id, issueId))
    .limit(1);
  return {
    mergedAt: row?.mergedAt ?? null,
    commitSha: row?.mergedCommitSha ?? null,
    landing: row?.mergedLanding ?? null,
    artifacts: row?.mergedArtifacts ?? null,
    target: row?.mergedTarget ?? null,
  };
}

/** A stamp already holding this commit takes the target and head the observation read, never kept stale. */
export async function correctObserved(
  executor: Tx,
  args: { issueId: string; commitSha: string; target: string; head: MergedHead | null | undefined },
  actor: OutboxActor | null,
  via: MergeStampVia,
): Promise<void> {
  const [prior] = await executor
    .select({
      projectId: issues.projectId,
      mergedTarget: issues.mergedTarget,
      mergedHead: issues.mergedHead,
    })
    .from(issues)
    .where(
      and(
        eq(issues.id, args.issueId),
        sql`lower(${issues.mergedCommitSha}) = ${args.commitSha.toLowerCase()}`,
      ),
    )
    .limit(1);
  if (!prior) return;
  const head = keptMergedHead(prior.mergedHead ?? null, args.head);
  const sameHead = JSON.stringify(head ?? null) === JSON.stringify(prior.mergedHead ?? null);
  if (prior.mergedTarget === args.target && sameHead) return;
  await executor
    .update(issues)
    .set({ mergedTarget: args.target, mergedHead: head ?? null, updatedAt: sql`now()` })
    .where(eq(issues.id, args.issueId));
  if (!actor) return;
  await emitEvent(executor, 'issue.updated', {
    issueId: args.issueId,
    projectId: prior.projectId,
    actor,
    fields: ['mergedTarget', 'mergedHead'],
    via,
    before: { mergedTarget: prior.mergedTarget, mergedHead: prior.mergedHead },
    after: { mergedTarget: args.target, mergedHead: head ?? null },
  });
}
