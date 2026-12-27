// `reopen` → `closed` on the reopened round's own passes (ISS-2093 c10): a reopened issue whose
// criteria all pass on a later build, with nothing new to land, closes on those verdicts. The
// requirement-fail way back (`fail-return.ts`) is judged first and is not changed by this.
//
// On a project that releases through change requests the reopen cleared the merge mark
// (`merge-record.ts:supersedeMergeOnReopen`), and nothing new landing means the host's merge before
// the reopen is still the issue's landing: the close writes it back from the projection.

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

/** The host's merge a change-request project's reopen cleared, read before the move's lock. */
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

/**
 * The close's fault, null where the passes close it, or undefined where this is not that close: a
 * landing since the reopen is a fix round, which goes on by the claim.
 */
export async function reopenPassFault(
  ctx: GuardContext,
  holderFault: () => Promise<GuardFault | null>,
): Promise<GuardFault | null | undefined> {
  const standing = await standingReopenOf(ctx.executor, ctx.issue.id);
  if (!standing.reopenedAt || standing.landedSince) return undefined;
  return (
    (await holderFault()) ??
    unmetUnread(ctx, 'it closes on the verdicts recorded since its reopen') ??
    (await criteriaTextUnread(ctx)) ??
    (await liveUnmetFault(ctx, new Set(), false, true))
  );
}

/**
 * The way back's own refusal, naming too why the passes do not close it: nothing has landed since
 * the reopen, so it would close once each live criterion holds a pass recorded after it.
 */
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
    detail: `${back.detail} Nothing has landed since the reopen, so this move also closes it on its verdicts, once each live criterion holds a pass recorded after the reopen; today: ${named}.`,
    details: { ...back.details, unmet: unmet ?? [], passes: passed.code },
  };
}

/** The cleared stamp written back, in the close's transaction and before its status write. */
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
