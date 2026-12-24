/**
 * What a recorded landing says of its issues' verdicts (REQ-45 BC-14). The landing already happened,
 * so its verdicts never refuse the record (BC-11); they are read beside it instead. Each live
 * criterion stands on a pass at the recorded commit, on one at an earlier commit that commit holds,
 * on a runtime reading, on a pass the verified rule does not count (a builder's own), or on none.
 *
 * How a verdict counts is `landed-build.ts:weighOnLanded`'s, unchanged: a criterion counted there
 * reads as standing at the commit, and only what it does not count is placed further. A pass at an
 * earlier commit is carried to the recorded one as `issues/landed-carriage.ts` carries it (ISS-845): the
 * files changed between them are read from the source host where the project has one, and a pass
 * covering one of them, or covering anything where they were not read, does not stand there.
 */

import type { MergedHead } from '@forge/contracts/landing-artifacts';
import type { ReleaseShippedFailing } from '@forge/contracts/releases';
import { landedCommitOf, verdictEarns } from '@forge/contracts/verdict-identity';
import {
  carriedToLanding,
  filesNamed,
  type StandingCriterion,
  standingCriteriaOf,
} from '../issues/index.js';
import { pairKey } from '../runners/index.js';
import { ancestrySourceFor } from './ancestry-source.js';
import { type ChangedBetween, changedBetweenOf } from './carriage.js';
import type { JudgedBuildDeps } from './judged-build.js';
import { holdingPair, readHolding, weighOnLanded } from './landed-build.js';
import { failStandingAt } from './landing-fail-history.js';
import { olderFailsOf } from './landing-fail-reads.js';

const WHOLE = /^[0-9a-f]{40}$/;
const short = (sha: string) => sha.slice(0, 12);

export type CoverageBasis = 'commit' | 'earlier' | 'runtime' | 'unverified' | 'fail' | 'none';

/** One live criterion placed against the recorded commit; `at` is the commit or runtime it stands on. */
export interface CriterionCoverage {
  criterion: number;
  basis: CoverageBasis;
  at: string | null;
  why: string | null;
}

type Placed =
  | CriterionCoverage
  | { criterion: number; candidate: string; fail: boolean; covers: readonly string[] | null };

function place(
  commit: string,
  c: StandingCriterion,
  head: MergedHead | null,
  judgedOn: string | null,
): Placed {
  const none = (why: string): CriterionCoverage => ({
    criterion: c.criterion,
    basis: 'none',
    at: null,
    why,
  });
  if (weighOnLanded(commit, c, null, head, judgedOn).counts) {
    return { criterion: c.criterion, basis: 'commit', at: commit, why: null };
  }
  const v = c.verdict;
  if (!v) return none('no verdict was recorded');
  // a fail stands against what shipped wherever the recorded commit holds what it judged
  const fail = v.verdict === 'fail';
  if (!fail && !verdictEarns(v.verdict)) return none(`its verdict is \`${v.verdict}\``);
  if (!fail && v.unverified)
    return { criterion: c.criterion, basis: 'unverified', at: null, why: v.unverified };
  const at = v.at;
  if (!at) {
    return fail
      ? { criterion: c.criterion, basis: 'fail', at: null, why: null }
      : none('it names nothing it was judged against');
  }
  // the one reading of the commit a verdict names on a landing (contracts `landedCommitOf`)
  const named = landedCommitOf(at.kind === 'source' ? 'commit' : at.kind, at.value, judgedOn);
  if ('sha' in named) {
    return { criterion: c.criterion, candidate: named.sha, fail, covers: v.covers ?? null };
  }
  if (fail) return { criterion: c.criterion, basis: 'fail', at: at.value, why: null };
  if (at.kind === 'runtime') {
    return { criterion: c.criterion, basis: 'runtime', at: at.value, why: null };
  }
  return none(`it was ${named.why}`);
}

/** `c1, c2-4`: criterion numbers, consecutive runs folded. */
export function criteriaList(ns: readonly number[]): string {
  const sorted = [...new Set(ns)].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && (sorted[j + 1] as number) === (sorted[j] as number) + 1) j++;
    runs.push(i === j ? `c${sorted[i]}` : `c${sorted[i]}-${sorted[j]}`);
    i = j + 1;
  }
  return runs.join(', ');
}

/**
 * Per earlier commit `commit` holds, the files that changed from it to `commit`, read from the
 * project's source host (`carriage.ts:changedBetweenOf`); where it has none, why they were not read.
 */
async function changedSince(
  projectId: string,
  earlier: readonly string[],
  commit: string,
): Promise<Map<string, ChangedBetween>> {
  const out = new Map<string, ChangedBetween>();
  if (earlier.length === 0) return out;
  let source: Awaited<ReturnType<typeof ancestrySourceFor>> | null = null;
  try {
    source = await ancestrySourceFor(projectId);
  } catch {
    source = null;
  }
  for (const sha of earlier) {
    out.set(
      sha,
      source?.kind === 'host'
        ? await changedBetweenOf(source.host, sha, commit)
        : { kind: 'unread', why: 'this project has no source host to read them from' },
    );
  }
  return out;
}

/** How many commits `commit` adds after `from`, where a source host can list them; null otherwise. */
async function commitsAdded(
  projectId: string,
  from: string,
  commit: string,
): Promise<string | null> {
  try {
    const source = await ancestrySourceFor(projectId);
    if (source.kind !== 'host') return null;
    const range = await source.host.readRange(from, commit);
    if (!range.ok) return null;
    const n = range.commits.length;
    return `${range.complete ? '' : 'at least '}${n} commit${n === 1 ? '' : 's'}`;
  } catch {
    return null;
  }
}

/** The sentence one issue's coverage reads as, grouped by what each criterion stands on. */
function sentence(
  key: string,
  commit: string,
  owes: boolean,
  placed: readonly CriterionCoverage[],
  added: ReadonlyMap<string, string | null>,
): string {
  if (placed.length === 0) return `${key}: no live criteria`;
  const groups = new Map<string, number[]>();
  const add = (words: string, n: number) => groups.set(words, [...(groups.get(words) ?? []), n]);
  for (const p of placed) {
    if (p.basis === 'commit') add(`pass at \`${short(commit)}\``, p.criterion);
    else if (p.basis === 'earlier') {
      const at = p.at as string;
      const more = added.get(at);
      add(
        `pass at \`${short(at)}\`, which \`${short(commit)}\` holds${more ? ` (the recorded commit ${more})` : ''}`,
        p.criterion,
      );
    } else if (p.basis === 'runtime') add(`pass on runtime \`${p.at}\``, p.criterion);
    else if (p.basis === 'fail')
      add(p.at ? `failed at \`${WHOLE.test(p.at) ? short(p.at) : p.at}\`` : 'failed', p.criterion);
    else if (p.basis === 'unverified')
      add(`only a pass the verified rule does not count: ${p.why}`, p.criterion);
    else add(`no pass: ${p.why}`, p.criterion);
  }
  const owed = owes ? '' : "the project's document says its issues owe no verdict; ";
  const parts = [...groups].map(([words, ns]) => `${criteriaList(ns)} ${words}`);
  return `${key}: ${owed}${placed.length} live criteria, ${parts.join('; ')}`;
}

/** The failing criteria a landing shipped, or null where none failed (REQ-45 BC-14). */
export function shippedFailingOf(
  issueIds: readonly string[],
  coverage: ReadonlyMap<string, readonly CriterionCoverage[]>,
  shown: ReadonlyMap<string, string>,
): ReleaseShippedFailing | null {
  const criteria = issueIds.flatMap((issueId) =>
    (coverage.get(issueId) ?? [])
      .filter((c) => c.basis === 'fail')
      .map((c) => ({ issueId, issueKey: shown.get(issueId) ?? issueId, criterion: c.criterion })),
  );
  if (criteria.length === 0) return null;
  const named = issueIds.flatMap((id) => {
    const ns = criteria.filter((c) => c.issueId === id).map((c) => c.criterion);
    return ns.length > 0 ? [`${shown.get(id) ?? id} ${criteriaList(ns)}`] : [];
  });
  const n = criteria.length;
  return {
    count: n,
    criteria,
    sentence: `Shipped with ${n} failing criteri${n === 1 ? 'on' : 'a'}: ${named.join(', ')}`,
  };
}

/**
 * Each issue's live criteria placed against `commit`, and the reading each issue's line is. Reads
 * ancestry through the project's reader; a pair nobody could read is said, never guessed.
 */
export async function landingCoverage(
  projectId: string,
  issueIds: readonly string[],
  commit: string,
  shown: ReadonlyMap<string, string>,
  headOf: (issueId: string) => MergedHead | null,
  deps?: Pick<JudgedBuildDeps, 'ancestry'>,
): Promise<{ readings: string[]; coverage: Map<string, CriterionCoverage[]> }> {
  const standing = await standingCriteriaOf(issueIds);
  const placedOf = new Map<string, Placed[]>();
  for (const id of issueIds) {
    const s = standing.get(id);
    if (!s) continue;
    placedOf.set(
      id,
      s.criteria.map((c) => place(commit, c, headOf(id), s.judgedOn)),
    );
  }
  // a fail a later verdict superseded, which this landing does not count, still stands against what shipped
  const olderFails = await olderFailsOf(issueIds, (id) => standing.get(id)?.judgedOn ?? null);
  const failsBehind = (id: string, p: Placed): string[] =>
    'candidate' in p || p.basis === 'none' || p.basis === 'unverified'
      ? (olderFails.get(id)?.get(p.criterion) ?? [])
      : [];
  const candidates = [
    ...new Set([
      ...[...placedOf.values()].flatMap((placed) =>
        placed.flatMap((p) => ('candidate' in p ? [p.candidate] : [])),
      ),
      ...[...placedOf].flatMap(([id, placed]) => placed.flatMap((p) => failsBehind(id, p))),
    ]),
  ];
  const held = await readHolding(
    projectId,
    candidates.map((sha) => holdingPair(sha, commit)),
    deps,
  );
  const changed = await changedSince(
    projectId,
    candidates.filter((sha) => held.get(pairKey(holdingPair(sha, commit))) === true),
    commit,
  );
  const coverage = new Map<string, CriterionCoverage[]>();
  for (const [id, placed] of placedOf) {
    const standingFail = (p: Placed, said: CriterionCoverage): CriterionCoverage => {
      if (said.basis !== 'none' && said.basis !== 'unverified') return said;
      const at = failStandingAt(failsBehind(id, p), commit, (sha) =>
        held.get(pairKey(holdingPair(sha, commit))) === true ? true : undefined,
      );
      return at ? { criterion: p.criterion, basis: 'fail', at, why: null } : said;
    };
    const cover = (p: Placed): CriterionCoverage => {
      if (!('candidate' in p)) return p;
      const answer = held.get(pairKey(holdingPair(p.candidate, commit)));
      if (answer === true && p.fail) {
        return { criterion: p.criterion, basis: 'fail', at: p.candidate, why: null };
      }
      if (answer === true) {
        const read = changed.get(p.candidate);
        const paths = read?.kind === 'read' ? { paths: read.paths } : {};
        const carried = carriedToLanding(commit, p.candidate, p.covers, {
          kind: 'descends',
          ...paths,
        });
        if (carried?.kind === 'carried') {
          return { criterion: p.criterion, basis: 'earlier', at: p.candidate, why: null };
        }
        return { criterion: p.criterion, basis: 'none', at: null, why: carried?.why ?? null };
      }
      const was = p.fail ? 'its verdict is `fail`, and ' : '';
      const why =
        answer === false
          ? `${was}it was judged at \`${short(p.candidate)}\`, which \`${short(commit)}\` does not hold`
          : `${was}it was judged at \`${short(p.candidate)}\`, and whether \`${short(commit)}\` holds it was not read: ${answer?.unread ?? 'it was not asked'}`;
      return { criterion: p.criterion, basis: 'none', at: null, why };
    };
    coverage.set(
      id,
      placed.map((p) => standingFail(p, cover(p))),
    );
  }
  const earlier = [
    ...new Set(
      [...coverage.values()].flat().flatMap((c) => (c.basis === 'earlier' && c.at ? [c.at] : [])),
    ),
  ];
  const added = new Map(
    await Promise.all(
      earlier.map(async (sha) => [sha, await commitsAdded(projectId, sha, commit)] as const),
    ),
  );
  const said = new Map(
    [...added].map(([sha, more]) => {
      const read = changed.get(sha);
      const files = read?.kind === 'read' && read.paths.length > 0 ? filesNamed(read.paths) : null;
      const parts = [more ? `adds ${more}` : null, files ? `changes ${files}` : null];
      return [sha, parts.filter(Boolean).join(' and ') || null];
    }),
  );
  const readings = issueIds.flatMap((id) => {
    const placed = coverage.get(id);
    if (!placed) return [];
    return [sentence(shown.get(id) ?? id, commit, standing.get(id)?.owes ?? true, placed, said)];
  });
  return { readings, coverage };
}
