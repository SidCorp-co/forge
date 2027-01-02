// ISS-2418 c4: a person's word in a room approves the one held act it answers, once, within the hour.

import type { ProjectPermission } from '@forge/contracts/permissions';
import type { TierAct } from '@forge/contracts/tiers';
import { and, desc, eq, gt, gte, isNotNull, isNull, lte, notExists, sql } from 'drizzle-orm';
import { currentPatScope } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import { tierApprovals, tierHeldActs } from '../db/schema-tier-approvals.js';

export const TIER_APPROVAL_MINUTES = 60;
export const HELD_ACT_HOURS = 24;

export function approvingPermission(kind: string): ProjectPermission {
  if (kind === 'environment' || kind === 'variable') return 'env.manage';
  if (kind === 'server') return 'servers.approve';
  return 'project.admin';
}

export type HeldAct = typeof tierHeldActs.$inferSelect;

export async function keepTierApproval(input: {
  projectId: string;
  act: TierAct;
  resource: { kind: string; name: string };
  approvedBy: string;
  recordedBy: string | null;
  cited: { rid: string; thread: string; message: string };
  heldActId: string;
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
      heldActId: input.heldActId,
      expiresAt: sql`now() + make_interval(mins => ${TIER_APPROVAL_MINUTES})`,
    })
    .returning();
  if (!row) throw new Error('project-config: a tier approval insert returned no row');
  return row;
}

export type ApprovedResource = { kind: string; name: string | null } | null;

export const variableWords = (t: { key?: string | null; environment: string | null }) => [
  { kind: 'variable', name: t.key ?? null },
  { kind: 'environment', name: t.environment },
];

type Named = { kind: string; name: string };
const namedOf = (resources: readonly ApprovedResource[]): Named[] =>
  resources
    .filter((r): r is Named => typeof r?.name === 'string' && r.name.length > 0)
    .map((r) => ({ kind: r.kind, name: r.name }));

// a word admits one act: every check of that act inside one request reads the word it used
const usedInRequest = new WeakMap<object, Map<string, typeof tierApprovals.$inferSelect>>();

/**
 * The word that admits this act, used now (ISS-2418 c4): one recorded for an act held on exactly
 * these resources, or fewer of them, never a server order's, and not used before.
 */
export async function approvalFor(
  projectId: string,
  resources: readonly ApprovedResource[],
  act: TierAct,
) {
  const named = namedOf(resources);
  if (named.length === 0) return null;
  const scope = currentPatScope();
  const key = `${projectId}|${act}|${JSON.stringify(named)}`;
  const seen = scope ? usedInRequest.get(scope)?.get(key) : undefined;
  if (seen) return seen;
  const [row] = await db
    .update(tierApprovals)
    .set({ usedAt: sql`now()` })
    .where(
      eq(
        tierApprovals.id,
        sql`(SELECT a.id FROM ${tierApprovals} a JOIN ${tierHeldActs} h ON h.id = a.held_act_id
              WHERE a.project_id = ${projectId} AND a.act = ${act} AND a.used_at IS NULL
                AND a.expires_at > now() AND h.ref IS NULL
                AND ${JSON.stringify(named)}::jsonb @> h.resources
              ORDER BY a.at DESC LIMIT 1 FOR UPDATE OF a SKIP LOCKED)`,
      ),
    )
    .returning();
  if (row && scope) {
    const map = usedInRequest.get(scope) ?? new Map();
    map.set(key, row);
    usedInRequest.set(scope, map);
  }
  return row ?? null;
}

/** The word recorded for this one held server order, used now; none once it has admitted it. */
export async function approvalForOrder(projectId: string, commandId: string) {
  const [row] = await db
    .update(tierApprovals)
    .set({ usedAt: sql`now()` })
    .where(
      and(
        eq(tierApprovals.projectId, projectId),
        isNull(tierApprovals.usedAt),
        gt(tierApprovals.expiresAt, sql`now()`),
        sql`${tierApprovals.heldActId} IN (SELECT id FROM ${tierHeldActs} WHERE ref = ${commandId})`,
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * Keep that the project's own tier policy held this act for a person's word: what a word answers.
 * The same act still open is kept once, so a retried call adds nothing to answer.
 */
export async function keepHeldAct(
  projectId: string,
  act: TierAct,
  resources: readonly ApprovedResource[],
  door: string | null,
  ref: string | null = null,
): Promise<string | null> {
  const named = namedOf(resources);
  if (named.length === 0) return null;
  const open = await openHeldActs(projectId, new Date(), act);
  const same = open.find(
    (h) =>
      h.ref === null &&
      ref === null &&
      h.door === door &&
      JSON.stringify(h.resources) === JSON.stringify(named),
  );
  if (same) return same.id;
  const [row] = await db
    .insert(tierHeldActs)
    .values({ projectId, act, resources: named, door, ref })
    .returning({ id: tierHeldActs.id });
  return row?.id ?? null;
}

/**
 * The acts held in this project for a word of `act` in the day before `at` that no word has
 * answered yet, newest first: what a person's word written at `at` can answer.
 */
export async function openHeldActs(projectId: string, at: Date, act: TierAct): Promise<HeldAct[]> {
  const since = new Date(at.getTime() - HELD_ACT_HOURS * 3_600_000);
  return db
    .select()
    .from(tierHeldActs)
    .where(
      and(
        eq(tierHeldActs.projectId, projectId),
        eq(tierHeldActs.act, act),
        lte(tierHeldActs.at, at),
        gte(tierHeldActs.at, since),
        notExists(
          db
            .select({ one: sql`1` })
            .from(tierApprovals)
            .where(
              and(isNotNull(tierApprovals.heldActId), eq(tierApprovals.heldActId, tierHeldActs.id)),
            ),
        ),
      ),
    )
    .orderBy(desc(tierHeldActs.at));
}

export const approvalDetail = (row: { approvedBy: string; messageId: string }) => ({
  approvedBy: row.approvedBy,
  message: row.messageId,
});
