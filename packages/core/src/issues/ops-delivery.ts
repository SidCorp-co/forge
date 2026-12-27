// An ops delivery was made by hand on a project with no repository, so no run ever claimed it.

import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { type IssueStatus, issues } from '../db/schema.js';
import { projectConfigDocuments } from '../db/schema-project-config.js';
import { claimDoor, quote } from './transition-faults.js';
import type { GuardContext, GuardFault } from './transition-guards.js';

interface OpsDelivery {
  noRepository: boolean;
  marked: boolean;
  code: boolean;
}

export async function readOpsDelivery(
  executor: Pick<Tx, 'select'>,
  issueId: string,
): Promise<OpsDelivery> {
  const [row] = await executor
    .select({
      source: sql<string | null>`${projectConfigDocuments.document} -> 'source' ->> 'type'`,
      marked: sql<boolean>`(${issues.mergedAt} IS NOT NULL)`,
      code: sql<boolean>`(coalesce(${issues.mergedCommitSha}, '') <> '' OR ${issues.mergedPaths} IS NOT NULL)`,
    })
    .from(issues)
    .leftJoin(projectConfigDocuments, eq(projectConfigDocuments.projectId, issues.projectId))
    .where(eq(issues.id, issueId))
    .limit(1);
  return {
    noRepository: row !== undefined && (row.source === null || row.source === 'none'),
    marked: row?.marked === true,
    code: row?.code === true,
  };
}

export const isOpsDelivery = (d: OpsDelivery): boolean => d.noRepository && d.marked && !d.code;

export function closeRouteFrom(issueId: string, from: IssueStatus, delivery: OpsDelivery): string {
  const move = `\`POST /api/issues/${issueId}/transition\` { "toStatus": … }`;
  if (from === 'open' && isOpsDelivery(delivery)) {
    return `This is an ops delivery on a project with no repository: move it from \`open\` to \`awaiting_release\`, then to \`closed\` (${move}); no claim is needed.`;
  }
  const mark = `mark what landed (\`POST /api/issues/${issueId}/merge\`, naming the \`commit\` or, for an act outside a repository, the \`landing\`)`;
  const onward =
    'move it to `awaiting_release`, then `closed` by the run holding it or its release';
  if (from === 'in_progress') return `From \`in_progress\`: ${mark}, ${onward} (${move}).`;
  const take = claimDoor(issueId, 'move it to `in_progress`');
  return delivery.noRepository && from === 'open'
    ? `From \`open\` on a project with no repository: ${mark}, then move it to \`awaiting_release\` and \`closed\` (${move}); no claim is needed.`
    : `From ${quote(from)}: ${take}; ${mark}, ${onward} (${move}).`;
}

export async function opsDeliveryGuard(
  ctx: GuardContext,
  held: () => Promise<GuardFault | null>,
): Promise<GuardFault | null> {
  const delivery = await readOpsDelivery(ctx.executor, ctx.issue.id);
  if (delivery.noRepository && !delivery.code) return held();
  const why = delivery.noRepository
    ? 'its mark names code (a commit or read paths)'
    : 'this project lands in a repository';
  return {
    code: 'ILLEGAL_TRANSITION',
    detail: `\`open\` → \`awaiting_release\` is the move of an ops delivery on a project with no repository, and ${why}. ${closeRouteFrom(ctx.issue.id, ctx.from, { ...delivery, noRepository: false })}`,
    details: {
      from: ctx.from,
      to: ctx.to,
      noRepository: delivery.noRepository,
      code: delivery.code,
    },
  };
}
