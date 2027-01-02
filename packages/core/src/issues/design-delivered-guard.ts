// The delivery a design-only issue closes on (REQ-45 BC-4): its merge mark names design revisions
// alone and every one it drew is approved; a proof-only issue closes the same way once its criteria pass. Read by the `released` and `design_delivered` guards, and
// by `fail_routed` on the edge from `reopen` to `closed`, which a design-only issue closes along too.

import { sql } from 'drizzle-orm';
import { listCriteriaOf } from './criteria/store.js';
import { designHeldSql, designHoldsOf, designOnlyMarkSql } from './design-delivery.js';
import { closeRouteFrom, readOpsDelivery } from './ops-delivery.js';
import { quote } from './transition-faults.js';
import type { GuardContext, GuardFault } from './transition-guards.js';

export interface DesignDelivery {
  /** The merge mark names design artifacts and nothing else: no commit, no paths. */
  designOnly: boolean;
  /** The design revisions the mark names. */
  marked: string[];
  /** `<flow> rev <n>` of every revision this issue drew that was approved. */
  approved: string[];
  /** `<flow> rev <n>` of every revision it delivers that is not approved yet. */
  unapproved: string[];
}

export async function readDesignDelivery(ctx: GuardContext): Promise<DesignDelivery> {
  const rows = (await ctx.executor.execute(sql`
    SELECT ${designOnlyMarkSql(sql`i`)} AS design_only,
           coalesce((SELECT array_agg(a->>'ref') FROM jsonb_array_elements(
                       CASE WHEN jsonb_typeof(i.merged_artifacts) = 'array' THEN i.merged_artifacts ELSE '[]'::jsonb END) a),
                    '{}') AS marked,
           coalesce((SELECT array_agg(DISTINCT w.flow || ' rev ' || d.revision)
                       FROM project_workflow_designs d JOIN project_workflows w ON w.id = d.workflow_id
                      WHERE d.design_issue_id = i.id AND d.decision = 'approve'), '{}') AS approved,
           ${designHeldSql(sql`i.id`)} AS held
      FROM issues i WHERE i.id = ${ctx.issue.id}
  `)) as unknown as Array<{
    design_only: boolean;
    marked: string[];
    approved: string[];
    held: boolean;
  }>;
  const row = rows[0];
  if (!row) return { designOnly: false, marked: [], approved: [], unapproved: [] };
  const unapproved = row.held
    ? ((await designHoldsOf(ctx.executor, [ctx.issue.id])).get(ctx.issue.id) ?? []).map(
        (h) => `${h.flow} rev ${h.revision}`,
      )
    : [];
  return {
    designOnly: row.design_only === true,
    marked: row.marked,
    approved: row.approved,
    unapproved,
  };
}

export function designShortfall(d: DesignDelivery): string {
  if (d.unapproved.length > 0) return `design ${d.unapproved.join(', ')} is not approved yet`;
  return 'no design revision it drew is approved';
}

/**
 * A proof-only delivery (ISS-2276 c28, gwork ISS-455): the mark names `record` artifacts alone (what
 * was read live, no commit, no paths), and every live criterion's newest verdict passes. It ships
 * nothing a release carries, so it closes on its evidence and joins no roster. Null where it is one;
 * else why not, or null for a mark that is not a proof at all.
 */
async function proofShortfall(ctx: GuardContext): Promise<string | null | 'not-proof'> {
  const rows = (await ctx.executor.execute(sql`
    SELECT coalesce((i.merged_at IS NOT NULL AND coalesce(trim(i.merged_commit_sha), '') = ''
      AND i.merged_paths IS NULL AND jsonb_typeof(i.merged_artifacts) = 'array'
      AND jsonb_array_length(i.merged_artifacts) > 0
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(i.merged_artifacts) pa
                       WHERE pa->>'surface' IS DISTINCT FROM 'record')), false) AS proof
      FROM issues i WHERE i.id = ${ctx.issue.id}`)) as unknown as Array<{ proof: boolean }>;
  if (rows[0]?.proof !== true) return 'not-proof';
  const criteria =
    (await listCriteriaOf(ctx.executor, [ctx.issue.id], true)).get(ctx.issue.id) ?? [];
  if (criteria.length === 0) return 'it holds no criterion its evidence could pass';
  const open = criteria.filter((c) => c.latest?.verdict !== 'pass').map((c) => `c${c.n}`);
  return open.length === 0
    ? null
    : `its evidence has not passed ${open.join(', ')}: record a passing verdict for each, or move it out on the record`;
}

/** closed from a live status: the issue is design-only and every revision it delivers is approved, or proof-only and every criterion passed. */
export async function designDeliveredGuard(ctx: GuardContext): Promise<GuardFault | null> {
  const d = await readDesignDelivery(ctx);
  if (d.designOnly && d.unapproved.length === 0 && d.approved.length > 0) return null;
  const proof = d.designOnly ? 'not-proof' : await proofShortfall(ctx);
  if (proof === null) return null;
  const why = d.designOnly
    ? designShortfall(d)
    : proof !== 'not-proof'
      ? `its mark names a proof alone (\`record\` artifacts) and ${proof}`
      : `its merge mark does not name design revisions alone (a commit, read paths, or a non-design artifact is on it, or there is no mark), so its work ships through a release. An issue whose whole delivery is a proof (what was read live, nothing built) is marked with \`artifacts: [{ surface: "record", ref, change }]\` and no commit, and closes along this move once each criterion passes, with no release`;
  return {
    code: 'DESIGN_NOT_DELIVERED',
    detail: `${quote(ctx.from)} → \`closed\` is the close of an issue whose only deliverable is a design, once its design revisions are approved, and ${why}. ${closeRouteFrom(ctx.issue.id, ctx.from, await readOpsDelivery(ctx.executor, ctx.issue.id))}`,
    details: {
      from: ctx.from,
      to: ctx.to,
      designOnly: d.designOnly,
      marked: d.marked,
      approved: d.approved,
      unapproved: d.unapproved,
    },
  };
}
