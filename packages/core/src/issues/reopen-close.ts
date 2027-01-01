// ISS-2093 c10. A change-request reopen cleared the mark, so the host merge before it is written back.

import type { OutboxActor } from '@forge/contracts/outbox-events';
import { releaseThroughChangeRequests } from '@forge/contracts/releases';
import { sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { criteriaTextUnread, unmetUnread } from './close-in-scope.js';
import { liveUnmetFault } from './close-live-unmet.js';
import { targetBranchSql } from './host-landing.js';
import { lastUnmarkedAt } from './mark-trail.js';
import { identifiedMergeForIssue } from './merge-identity.js';
import { recordIssueMerge } from './merge-record.js';
import type { ObservedMerge } from './observed-merges.js';
import { readProjectDocument } from './ports.js';
import { standingReopenOf } from './reopen-standing.js';
import type { GuardContext, GuardFault } from './transition-guards.js';

export async function readClearedLanding(
  issue: { id: string; projectId: string },
  actor: OutboxActor,
): Promise<ObservedMerge | null> {
  const document = (await readProjectDocument(issue.projectId))?.document;
  if (!releaseThroughChangeRequests(document)) return null;
  const [row] = (await db.execute(sql`
    SELECT i.merged_at, ${targetBranchSql(sql`i`)} AS target FROM issues i
     WHERE i.id = ${issue.id}::uuid`)) as unknown as Array<{
    merged_at: Date | string | null;
    target: string | null;
  }>;
  if (!row || row.merged_at || !row.target) return null;
  const { reopenedAt } = await standingReopenOf(db, issue.id);
  if (!reopenedAt) return null;
  const merge = await identifiedMergeForIssue(issue.id, actor, row.target);
  if (!merge || merge.mergedAt > reopenedAt) return null;
  const unmarked = await lastUnmarkedAt(issue.id);
  return unmarked && unmarked >= merge.mergedAt ? null : merge;
}

export async function reopenPassFault(
  ctx: GuardContext,
  holderFault: () => Promise<GuardFault | null>,
): Promise<GuardFault | null | undefined> {
  const standing = await standingReopenOf(ctx.executor, ctx.issue.id);
  if (!standing.reopenedAt || standing.landedSince) return undefined;
  return (
    (await holderFault()) ??
    unmetUnread(ctx, 'it closes on its verdicts, those before its reopen included') ??
    (await criteriaTextUnread(ctx)) ??
    (await liveUnmetFault(ctx, new Set(), false, true))
  );
}

export function withPassRoute(back: GuardFault, passed: GuardFault): GuardFault {
  const { unmet, pending } = passed.details as {
    unmet?: { criterion: number; why: string }[];
    pending?: string[];
  };
  const named = unmet
    ? [
        ...unmet.map((u) => `criterion ${u.criterion}: ${u.why}`),
        ...(pending ?? []).map((why) => `pending on the whole issue: ${why}`),
      ].join('; ')
    : passed.detail;
  return {
    ...back,
    detail: `${back.detail} Nothing has landed since the reopen, so this move also closes it on its verdicts, once each live criterion holds a pass, one recorded before the reopen counting; today: ${named}.`,
    details: { ...back.details, unmet: unmet ?? [], passes: passed.code },
  };
}

export async function restoreClearedLanding(
  tx: Tx,
  issueId: string,
  merge: ObservedMerge,
  actor: OutboxActor,
): Promise<void> {
  await recordIssueMerge(tx, {
    issueId,
    evidence: {
      kind: 'observed',
      commitSha: merge.commitSha,
      mergedAt: merge.mergedAt,
      target: merge.target,
    },
    actor,
    via: 'repository',
  });
}
