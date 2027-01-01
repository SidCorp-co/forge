// ISS-2418 c4: a person's word in a room approves one act on one resource for an hour.

import type { ProjectPermission } from '@forge/contracts/permissions';
import type { TierAct } from '@forge/contracts/tiers';
import { and, desc, eq, gt, or, sql } from 'drizzle-orm';
import { currentPatScope } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import { tierApprovals } from '../db/schema-tier-approvals.js';

export const TIER_APPROVAL_MINUTES = 60;

export function approvingPermission(kind: string): ProjectPermission {
  if (kind === 'environment' || kind === 'variable') return 'env.manage';
  if (kind === 'server') return 'servers.approve';
  return 'project.admin';
}

export async function keepTierApproval(input: {
  projectId: string;
  act: TierAct;
  resource: { kind: string; name: string };
  approvedBy: string;
  recordedBy: string | null;
  cited: { rid: string; thread: string; message: string };
}) {
  const [row] = await db
    .insert(tierApprovals)
    .values({
      projectId: input.projectId,
      act: input.act,
      resourceKind: input.resource.kind,
      resourceName: input.resource.name,
      approvedBy: input.approvedBy,
      recordedBy: input.recordedBy,
      tokenId: currentPatScope()?.tokenId ?? null,
      rid: input.cited.rid,
      thread: input.cited.thread,
      messageId: input.cited.message,
      expiresAt: sql`now() + make_interval(mins => ${TIER_APPROVAL_MINUTES})`,
    })
    .returning();
  if (!row) throw new Error('project-config: a tier approval insert returned no row');
  return row;
}

export type ApprovedResource = { kind: string; name: string | null } | null;

/** A variable write is opened by a word on the variable or on its environment, each by its own kind. */
export const variableWords = (t: { key?: string | null; environment: string | null }) => [
  { kind: 'variable', name: t.key ?? null },
  { kind: 'environment', name: t.environment },
];

/** The live word on one of these resources, matched on kind and name both (ISS-2418 c4). */
export async function approvalFor(
  projectId: string,
  resources: readonly ApprovedResource[],
  act: TierAct,
) {
  const named = resources.filter(
    (r): r is { kind: string; name: string } => typeof r?.name === 'string' && r.name.length > 0,
  );
  if (named.length === 0) return null;
  const [row] = await db
    .select()
    .from(tierApprovals)
    .where(
      and(
        eq(tierApprovals.projectId, projectId),
        eq(tierApprovals.act, act),
        or(
          ...named.map((r) =>
            and(eq(tierApprovals.resourceKind, r.kind), eq(tierApprovals.resourceName, r.name)),
          ),
        ),
        gt(tierApprovals.expiresAt, sql`now()`),
      ),
    )
    .orderBy(desc(tierApprovals.at))
    .limit(1);
  return row ?? null;
}

export const approvalDetail = (row: { approvedBy: string; messageId: string }) => ({
  approvedBy: row.approvedBy,
  message: row.messageId,
});
