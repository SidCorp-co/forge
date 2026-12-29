// A cut leaving out a gate landing beneath a listed landing no other listed landing is above is
// refused (ISS-2368): ordered by the commit graph, never by when the merges were recorded.
import type { ReleaseRangeUnchecked } from '@forge/contracts/release-page';
import { desc, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';
import { issueDisplayIds, markedCommitsOf } from '../issues/index.js';
import { agrees } from '../lib/plural.js';
import { type AncestryPair, pairKey } from '../runners/index.js';
import { ancestrySourceFor } from './ancestry-source.js';
import {
  type OutsideIssue,
  outsideGateIssues,
  placeOutside,
  placeOutsideOf,
} from './range-outside.js';
import { refuseRelease } from './refuse.js';
import { rangeBaseOf } from './shipped-range.js';

export interface CutRangeUnchecked {
  says: string;
  issues: ReleaseRangeUnchecked[];
}

interface Landing {
  key: string;
  commit: string | null;
}

const short = (sha: string | null) => (sha ?? '').slice(0, 7);

const listed = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

async function rosterLandings(issueIds: readonly string[]): Promise<Landing[]> {
  const ordered = await db
    .select({ id: issues.id })
    .from(issues)
    .where(inArray(issues.id, [...issueIds]))
    .orderBy(sql`${issues.mergedAt} DESC NULLS LAST`, desc(issues.id));
  const ids = ordered.map((r) => r.id);
  const [keys, marked] = await Promise.all([issueDisplayIds(ids), markedCommitsOf(ids)]);
  const seen = new Set<string>();
  const out: Landing[] = [];
  for (const id of ids) {
    const commit = marked.get(id)?.sha ?? null;
    if (commit && seen.has(commit)) continue;
    if (commit) seen.add(commit);
    out.push({ key: keys.get(id) ?? id, commit });
  }
  return out;
}

async function topLandings(
  projectId: string,
  landings: readonly (Landing & { commit: string })[],
): Promise<(Landing & { commit: string })[] | { silent: string }> {
  if (landings.length <= 1) return [...landings];
  const source = await ancestrySourceFor(projectId);
  if (source.kind === 'none') return { silent: source.why };
  const under = async (pairs: AncestryPair[]) => {
    const answers = await source.reader.ask(pairs);
    if ('silent' in answers) return answers;
    return (p: AncestryPair) => answers.get(pairKey(p)) === true;
  };
  const [first, ...rest] = landings;
  if (!first) return [];
  const firstRead = await under(rest.map((l) => ({ commit: l.commit, release: first.commit })));
  if ('silent' in firstRead) return firstRead;
  const open = [
    first,
    ...rest.filter((l) => !firstRead({ commit: l.commit, release: first.commit })),
  ];
  if (open.length === 1) return open;
  const pairs = open.flatMap((a) =>
    open.filter((b) => b !== a).map((b) => ({ commit: a.commit, release: b.commit })),
  );
  const read = await under(pairs);
  if ('silent' in read) return read;
  return open.filter(
    (a) => !open.some((b) => b !== a && read({ commit: a.commit, release: b.commit })),
  );
}

export async function checkCutRange(
  projectId: string,
  issueIds: readonly string[],
): Promise<{ rangeUnchecked?: CutRangeUnchecked }> {
  const outside = await outsideGateIssues(projectId, { issueIds });
  if (outside.length === 0 || issueIds.length === 0) return {};
  const landings = await rosterLandings(issueIds);
  if (landings.length === 0) return {};
  const placed = landings.filter((l): l is Landing & { commit: string } => l.commit !== null);
  const tops = await topLandings(projectId, placed);
  const heads: Landing[] =
    'silent' in tops ? landings : [...tops, ...landings.filter((l) => l.commit === null)];
  const { base } = await rangeBaseOf(projectId, null);

  const carriedBy = new Map<string, { issue: OutsideIssue; head: Landing }>();
  const unchecked = new Map<string, ReleaseRangeUnchecked>();
  for (const head of heads) {
    const read =
      head.commit === null
        ? await placeOutsideOf(projectId, outside, base, {
            why: `${head.key}, a roster landing, names no commit to order by`,
          })
        : 'silent' in tops
          ? await placeOutside(outside, base, head.commit, {
              why: `nobody read its ancestry: ${tops.silent}`,
            })
          : await placeOutsideOf(projectId, outside, base, head.commit);
    for (const issue of read.carried)
      if (!carriedBy.has(issue.id)) carriedBy.set(issue.id, { issue, head });
    for (const u of read.unchecked) if (!unchecked.has(u.issueKey)) unchecked.set(u.issueKey, u);
  }

  if (carriedBy.size > 0) {
    const carried = outside.flatMap((i) => (carriedBy.has(i.id) ? [i] : []));
    const n = carried.length;
    const named = carried.map((i) => `${i.key} (landed at ${short(i.commit)})`).join(', ');
    const beneath = [...new Set([...carriedBy.values()].map((c) => c.head))];
    const landingsNamed = listed(beneath.map((h) => `${h.key}'s landing (${short(h.commit)})`));
    const keys = await issueDisplayIds([...issueIds]);
    const rosterKeys = issueIds.map((id) => keys.get(id) ?? id);
    const carrying = [...rosterKeys, ...carried.map((i) => i.key)].join(', ');
    const releaseOf = listed(beneath.map((h) => h.key));
    throw refuseRelease(
      'RELEASE_CUT_LEAVES_OUT_LANDED',
      `This roster leaves out ${n} ${agrees(n, 'issue', 'issues')} waiting at the release gate that landed beneath ${landingsNamed}, ${agrees(beneath.length, 'its topmost', 'each a top of the roster')}: ${named}. ` +
        `No release of ${releaseOf} can be built without ${agrees(n, 'it', 'them')}, so its run would push a release commit and then abort at its range report (RELEASE_RANGE_OUTSIDE_ROSTER); nothing was cut. ` +
        `Cut the roster that carries ${agrees(n, 'it', 'them')}: issueIds [${carrying}].`,
      '/issueIds',
    );
  }
  if (unchecked.size === 0) return {};
  const n = unchecked.size;
  const rangeUnchecked = {
    says:
      `The cut could not check whether its roster carries every landing beneath ${listed(heads.map((h) => `${h.key}'s`))}: ` +
      `${n} ${agrees(n, 'issue', 'issues')} waiting outside the roster could not be placed, each with why. ` +
      `The release run's range report reads ${agrees(n, 'it', 'them')} again and refuses one its head carries.`,
    issues: [...unchecked.values()],
  };
  return { rangeUnchecked };
}
