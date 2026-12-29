// A cut leaving out a gate landing beneath its roster's newest landing is refused (ISS-2368).
import type { ReleaseRangeUnchecked } from '@forge/contracts/release-page';
import { desc, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';
import { issueDisplayIds, markedCommitsOf } from '../issues/index.js';
import { agrees } from '../lib/plural.js';
import { outsideGateIssues, placeOutsideOf } from './range-outside.js';
import { refuseRelease } from './refuse.js';
import { rangeBaseOf } from './shipped-range.js';

export interface CutRangeUnchecked {
  says: string;
  issues: ReleaseRangeUnchecked[];
}

const short = (sha: string | null) => (sha ?? '').slice(0, 7);

async function newestLanding(
  issueIds: readonly string[],
): Promise<{ key: string; commit: string | null } | null> {
  const [top] = await db
    .select({ id: issues.id })
    .from(issues)
    .where(inArray(issues.id, [...issueIds]))
    .orderBy(sql`${issues.mergedAt} DESC NULLS LAST`, desc(issues.id))
    .limit(1);
  if (!top) return null;
  const [keys, marked] = await Promise.all([issueDisplayIds([top.id]), markedCommitsOf([top.id])]);
  return { key: keys.get(top.id) ?? top.id, commit: marked.get(top.id)?.sha ?? null };
}

export async function checkCutRange(
  projectId: string,
  issueIds: readonly string[],
): Promise<{ rangeUnchecked?: CutRangeUnchecked }> {
  const outside = await outsideGateIssues(projectId, { issueIds });
  if (outside.length === 0 || issueIds.length === 0) return {};
  const top = await newestLanding(issueIds);
  if (!top) return {};
  const head = top.commit ?? {
    why: `${top.key}, the roster's newest landing, names no commit to order by`,
  };
  const { base } = await rangeBaseOf(projectId, null);
  const read = await placeOutsideOf(projectId, outside, base, head);
  if (read.carried.length > 0) {
    const n = read.carried.length;
    const named = read.carried.map((i) => `${i.key} (landed at ${short(i.commit)})`).join(', ');
    const keys = await issueDisplayIds([...issueIds]);
    const rosterKeys = issueIds.map((id) => keys.get(id) ?? id);
    const carrying = [...rosterKeys, ...read.carried.map((i) => i.key)].join(', ');
    throw refuseRelease(
      'RELEASE_CUT_LEAVES_OUT_LANDED',
      `This roster leaves out ${n} ${agrees(n, 'issue', 'issues')} waiting at the release gate that landed beneath ${top.key}'s landing (${short(top.commit)}), its newest: ${named}. ` +
        `No release of ${top.key} can be built without ${agrees(n, 'it', 'them')}, so its run would push a release commit and then abort at its range report (RELEASE_RANGE_OUTSIDE_ROSTER); nothing was cut. ` +
        `Cut the roster that carries ${agrees(n, 'it', 'them')}: issueIds [${carrying}].`,
      '/issueIds',
    );
  }
  if (read.unchecked.length === 0) return {};
  const n = read.unchecked.length;
  const rangeUnchecked = {
    says:
      `The cut could not check whether its roster carries every landing beneath ${top.key}'s: ` +
      `${n} ${agrees(n, 'issue', 'issues')} waiting outside the roster could not be placed, each with why. ` +
      `The release run's range report reads ${agrees(n, 'it', 'them')} again and refuses one its head carries.`,
    issues: read.unchecked,
  };
  return { rangeUnchecked };
}
