// Who holds a project's batch slot (ISS-1773). A release in flight (cut, not shipped) holds it, so a
// second cut is refused `BATCH_IN_FLIGHT`, with two exceptions that are named here and nowhere else:
//
// - a release whose whole roster production already carries holds nothing: its issues' landings are
//   in the commit the project's newest shipped release shipped (kept ancestry, `served_ancestry`) or
//   in a shipped release's own record, so it is a draft over work already live (adminhub-api 0.39.0
//   held the slot over ISS-291, whose commit v0.38.0 already carried, and refused the 0.38.1 hotfix);
// - a cut naming only critical issues is the hotfix lane off the production line, and a release in
//   flight over issues that are not all critical does not hold it. Two hotfixes still queue: a release
//   whose roster is all critical holds the slot against another.
//
// Read from Forge's own rows only; a pair the sweep kept no ancestry for reads as not carried, so the
// slot stays held and the refusal still names the release holding it.

import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues, servedAncestry } from '../db/schema.js';
import { markedCommitsOf } from '../issues/index.js';
import type { ActiveReleaseBatchInfo } from './queries.js';
import { shippedReleaseRuns } from './shipped-releases.js';

/** Why an active release does not hold the slot against this cut; `null` where it holds it. */
export type SlotYield = 'carried' | 'hotfix';

async function allCritical(issueIds: readonly string[]): Promise<boolean> {
  if (issueIds.length === 0) return false;
  const rows = await db
    .select({ id: issues.id, priority: issues.priority })
    .from(issues)
    .where(inArray(issues.id, [...issueIds]));
  return rows.length === issueIds.length && rows.every((r) => r.priority === 'critical');
}

/** Whether production already carries every issue of `roster`: shipped in a release, or its landing in the newest shipped commit. */
export async function productionCarries(
  projectId: string,
  roster: readonly string[],
): Promise<boolean> {
  if (roster.length === 0) return false;
  const shipped = await shippedReleaseRuns(projectId);
  const latest = shipped.at(-1);
  if (!latest) return false;
  const open = roster.filter((id) => !shipped.some((r) => r.issueIds.includes(id)));
  if (open.length === 0) return true;
  const landings = await markedCommitsOf(open);
  if (landings.size !== open.length) return false;
  const shas = [...new Set([...landings.values()].map((m) => m.sha))];
  const kept = await db
    .select({ judged: servedAncestry.judgedCommit })
    .from(servedAncestry)
    .where(
      and(
        eq(servedAncestry.projectId, projectId),
        eq(servedAncestry.servedCommit, latest.commit),
        eq(servedAncestry.carried, true),
        inArray(servedAncestry.judgedCommit, shas),
      ),
    );
  const carried = new Set(kept.map((k) => k.judged));
  return shas.every((s) => carried.has(s));
}

/**
 * Whether the release in flight lets a cut of `named` (or, naming none, of the gate's `fallback`
 * roster) through: `null` where it holds the slot, else why it does not.
 */
export async function slotYieldOf(
  projectId: string,
  active: Pick<ActiveReleaseBatchInfo, 'issueIds'>,
  named: readonly string[],
): Promise<SlotYield | null> {
  if (await productionCarries(projectId, active.issueIds)) return 'carried';
  if (named.length > 0 && (await allCritical(named)) && !(await allCritical(active.issueIds))) {
    return 'hotfix';
  }
  return null;
}
