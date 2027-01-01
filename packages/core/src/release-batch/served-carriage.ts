// ISS-1290 — a pass judged at a later served build counts on the release that shipped the issue, where
// that build carries the release's change unchanged. forge-dev deploys every push, so a judge sent
// for 0.4.0-dev.716 found 0.4.0-dev.717 (4198c1a6) served and recorded ISS-1272 c1 there; 4198c1a6
// descends from dev.716's head eff4f0b5, its added commits touch none of the issue's files, and the
// release still read 0 of 33 proven, because a commit verdict counted only at the release's own
// build. The carriage is the one judged-build reads (`served-over.ts:servedOver`), never a second
// path: what it cannot read stays uncounted and the release's criterion names why.

import { LIVE_PIPELINE_RUN_STATUSES, type PipelineRunStatus } from '@forge/contracts/run-machine';
import type { JudgedBuildIssue, ServedBuild } from '@forge/contracts/verdict-identity';
import { memoizedPerId } from '../db/read-memo.js';
import { type Carriage, carriageKey } from '../issues/index.js';
import { type ReleaseReadRun, releaseReadRuns } from '../pipeline/index.js';
import { mergeStepsOf } from './change-request-roster.js';
import type { IssueFact } from './release-facts.js';
import { tagOwedOf } from './release-tag-record.js';
import { persistedCarriage } from './served-ancestry.js';
import { type ServedOverDeps, servedOver } from './served-over.js';
import { type KeptRange, keptRangesOf } from './shipped-range.js';
import { type ShippedReleaseRun, shippedReleaseRuns } from './shipped-releases.js';
import { issueIdsOf } from './versions.js';

const WHOLE = /^[0-9a-f]{40}$/;

export interface EarlierBuild {
  earlier: Carriage;
}

/** Per issue, per `carriageKey(release head, other commit)`, what a later commit holds of the release, or the release of an earlier one. */
export type ServedCarriages = ReadonlyMap<string, ReadonlyMap<string, ServedBuild | EarlierBuild>>;

function earlierOf(
  judged: string,
  head: string,
  releases: readonly ShippedReleaseRun[],
  ranges: ReadonlyMap<string, KeptRange>,
  kept: Carriage | undefined,
): EarlierBuild | null {
  const from = releases.findIndex((r) => r.commit === judged);
  const to = releases.findIndex((r) => r.commit === head);
  const byRecord = from >= 0 && to > from;
  const listedBy = releases
    .slice(0, to + 1)
    .find((r) => ranges.get(r.runId)?.commits?.some((c) => c.sha.toLowerCase() === judged));
  if (!byRecord && !listedBy && kept?.kind !== 'descends') return null;
  const by = byRecord
    ? `release ${(releases[to] as ShippedReleaseRun).version} shipped after ${(releases[from] as ShippedReleaseRun).version} on the release record`
    : listedBy
      ? `release ${listedBy.version} lists it among the commits it shipped`
      : (kept as { by?: string }).by;
  const descends = (paths?: readonly string[]): EarlierBuild => ({
    earlier: { kind: 'descends', ...(by ? { by } : {}), ...(paths ? { paths } : {}) },
  });
  if (!byRecord && !listedBy) return descends();
  const changed = new Set<string>();
  let at = judged;
  let after = from;
  if (!byRecord && listedBy) {
    const range = ranges.get(listedBy.runId);
    const commits = range?.commits ?? [];
    if (range?.head.toLowerCase() !== listedBy.commit.toLowerCase()) return descends();
    const own = commits.findIndex((c) => c.sha.toLowerCase() === judged);
    for (const c of commits.slice(0, own)) for (const p of c.paths) changed.add(p);
    at = listedBy.commit.toLowerCase();
    after = releases.indexOf(listedBy);
  }
  for (const r of releases.slice(after + 1, to + 1)) {
    const range = ranges.get(r.runId);
    if (!range?.changed || range.base.toLowerCase() !== at || range.head.toLowerCase() !== r.commit)
      return descends();
    for (const c of range.changed) changed.add(c.path);
    at = r.commit;
  }
  return descends([...changed].sort());
}

export interface OpenReleaseRun {
  runId: string;
  version: string;
  /** The heads it records before shipping: its owed tag's commit, and each merge step's head. */
  heads: string[];
  issueIds: string[];
}

export interface ServedCarriageDeps extends ServedOverDeps {
  releases(projectId: string): Promise<ShippedReleaseRun[]>;
  open?(projectId: string): Promise<OpenReleaseRun[]>;
}

/** A release run as the open lineage reads it, or null where it shipped, ended or is no release batch. */
export function openReleaseOf(
  r: Pick<ReleaseReadRun, 'id' | 'version' | 'status' | 'releasedAt' | 'metadata' | 'roster'>,
): OpenReleaseRun | null {
  const live = LIVE_PIPELINE_RUN_STATUSES.includes(r.status as PipelineRunStatus);
  if (r.metadata.source !== 'release-batch' || r.releasedAt || !live) return null;
  const issueIds = issueIdsOf((r.roster ?? {}) as Record<string, unknown>);
  // a release that merges requests runs no job and reports no range: its steps name its heads
  const heads = [
    tagOwedOf(r.metadata)?.commit,
    ...(mergeStepsOf(r.metadata) ?? []).map((step) => step.headSha),
  ].flatMap((h) => (h && WHOLE.test(h.toLowerCase()) ? [h.toLowerCase()] : []));
  return { runId: r.id, version: r.version, heads: [...new Set(heads)], issueIds };
}

async function openReleaseRuns(projectId: string): Promise<OpenReleaseRun[]> {
  return (await releaseReadRuns(projectId)).flatMap((r) => openReleaseOf(r) ?? []);
}

function headsOfOpen(run: OpenReleaseRun, ranges: ReadonlyMap<string, KeptRange>): string[] {
  const reported = ranges.get(run.runId)?.head.toLowerCase();
  return [...new Set([...run.heads, ...(reported ? [reported] : [])])];
}

function openLineage(
  judged: readonly { issue: IssueFact; shas: string[] }[],
  open: readonly OpenReleaseRun[],
  ranges: ReadonlyMap<string, KeptRange>,
  kept: ReadonlyMap<string, Carriage> | undefined,
): { issueId: string; key: string; held: EarlierBuild }[] {
  return judged.flatMap(({ issue, shas }) =>
    open.flatMap((run) => {
      if (!run.issueIds.includes(issue.id)) return [];
      const range = ranges.get(run.runId);
      const commits = range?.commits ?? [];
      return headsOfOpen(run, ranges).flatMap((head) =>
        shas.flatMap((sha) => {
          if (sha === head) return [];
          const own = commits.findIndex((c) => c.sha.toLowerCase() === sha);
          const listed = own >= 0;
          const held = kept?.get(carriageKey(sha, head));
          if (!listed && held?.kind !== 'descends') return [];
          const by = listed
            ? `release ${run.version} lists it among the commits it cuts`
            : (held as { by?: string }).by;
          const read = listed && range?.head.toLowerCase() === head;
          const paths = read
            ? [...new Set(commits.slice(0, own).flatMap((c) => c.paths))].sort()
            : undefined;
          const earlier: Carriage = {
            kind: 'descends',
            ...(by ? { by } : {}),
            ...(paths ? { paths } : {}),
          };
          return [{ issueId: issue.id, key: carriageKey(head, sha), held: { earlier } }];
        }),
      );
    }),
  );
}

const LIVE_DEPS: ServedCarriageDeps = {
  releases: shippedReleaseRuns,
  open: openReleaseRuns,
  heldAncestry: persistedCarriage,
  // every issue's ask before a read's quiet point is one statement, however many releases it reads
  ranges: (runIds) => memoizedPerId('servedCarriageRanges', runIds, keptRangesOf),
};

/** The whole commits the issue's commit verdicts name, its voided ones included (`judged-before-reopen.ts`). */
function judgedCommitsOf(issue: IssueFact): string[] {
  const shas = new Set<string>();
  for (const list of [...issue.verdicts.values(), ...issue.voided.values()]) {
    for (const v of list) {
      const sha = v.identityKind === 'commit' ? v.commitSha?.trim().toLowerCase() : undefined;
      if (sha && WHOLE.test(sha)) shas.add(sha);
    }
  }
  return [...shas];
}

function passedOverFail(issue: IssueFact, sha: string): boolean {
  return [...issue.verdicts.values()].some((list) => {
    const passed = list.find(
      (v) => v.verdict === 'pass' && v.commitSha?.trim().toLowerCase() === sha,
    );
    return !!passed && list.some((v) => v.verdict !== 'pass' && v.at < passed.at);
  });
}

/**
 * What each commit an issue's commit verdicts name holds of every shipped release carrying the
 * issue, where the commit is not that release's own: read by `servedOver`, so a pass there counts on
 * the release only where it reads `unchanged` (`criterion-reading.ts`). Null on a project whose
 * releases are proven on a testing environment (`judgedOn`), where no commit verdict proves one.
 */
export async function servedCarriagesOf(
  projectId: string,
  facts: ReadonlyMap<string, IssueFact>,
  judgedOn: string | null,
  deps: ServedCarriageDeps = LIVE_DEPS,
): Promise<ServedCarriages | null> {
  if (judgedOn !== null) return null;
  const judged = [...facts.values()].flatMap((issue) => {
    const shas = judgedCommitsOf(issue);
    return shas.length > 0 ? [{ issue, shas }] : [];
  });
  if (judged.length === 0) return null;
  const releases = await deps.releases(projectId);
  const open = ((await deps.open?.(projectId)) ?? []).filter((r) =>
    judged.some(
      ({ issue, shas }) =>
        r.issueIds.includes(issue.id) && shas.some((sha) => passedOverFail(issue, sha)),
    ),
  );
  const openShas = judged.flatMap(({ issue, shas }) =>
    open.some((r) => r.issueIds.includes(issue.id)) ? shas : [],
  );
  const asked = judged.flatMap(({ issue, shas }) => {
    const heads = releases.filter((r) => r.issueIds.includes(issue.id)).map((r) => r.commit);
    return heads.flatMap((head) =>
      shas.filter((sha) => sha !== head).map((sha) => ({ issue, head, sha })),
    );
  });
  const kept = deps.heldAncestry
    ? await deps.heldAncestry(
        projectId,
        [...new Set(asked.map((a) => a.head))],
        [...new Set(asked.map((a) => a.sha))],
      )
    : undefined;
  const heldAncestry = kept
    ? async (_: string, judged: readonly string[], served: readonly string[]) =>
        new Map(
          judged.flatMap((j) =>
            served.flatMap((s) => {
              const held = kept.get(carriageKey(j, s));
              return held ? [[carriageKey(j, s), held] as const] : [];
            }),
          ),
        )
    : undefined;
  const earlierKept = deps.heldAncestry
    ? await deps.heldAncestry(
        projectId,
        [...new Set([...asked.map((a) => a.sha), ...openShas])],
        [...new Set([...asked.map((a) => a.head), ...open.flatMap((r) => r.heads)])],
      )
    : undefined;
  const index = new Map(releases.map((r, i) => [r.commit, i]));
  const between = new Set<string>();
  for (const { issue, head, sha } of asked) {
    const from = index.get(sha) ?? -1;
    const to = index.get(head) ?? -1;
    if (from >= 0 && to > from)
      for (const r of releases.slice(from + 1, to + 1)) between.add(r.runId);
    if (from < 0 && to >= 0 && passedOverFail(issue, sha))
      between.add((releases[to] as ShippedReleaseRun).runId);
  }
  for (const r of open) between.add(r.runId);
  const earlierRanges =
    (between.size > 0 ? await deps.ranges?.([...between]) : undefined) ??
    new Map<string, KeptRange>();
  const answers = await Promise.all(
    asked.map(
      ({ issue, head, sha }) =>
        earlierOf(sha, head, releases, earlierRanges, earlierKept?.get(carriageKey(sha, head))) ??
        servedOver(judgedIssueOf(projectId, issue), head, sha, releases, 'production', {
          ...deps,
          ...(heldAncestry ? { heldAncestry } : {}),
          // an issue with no number reads its id as its key, which no commit subject names
          keyOf: async () => (issue.key === issue.id ? null : issue.key),
        }),
    ),
  );
  const out = new Map<string, Map<string, ServedBuild | EarlierBuild>>();
  const put = (issueId: string, key: string, answer: ServedBuild | EarlierBuild) => {
    const held = out.get(issueId) ?? new Map<string, ServedBuild | EarlierBuild>();
    held.set(key, answer);
    out.set(issueId, held);
  };
  asked.forEach(({ issue, head, sha }, i) => {
    put(issue.id, carriageKey(head, sha), answers[i] as ServedBuild | EarlierBuild);
  });
  for (const { issueId, key, held } of openLineage(judged, open, earlierRanges, earlierKept)) {
    put(issueId, key, held);
  }
  return out;
}

function judgedIssueOf(projectId: string, issue: IssueFact): JudgedBuildIssue {
  return {
    id: issue.id,
    projectId,
    mergedAt: issue.merged.at,
    mergedCommitSha: issue.merged.commitSha,
    mergedPaths: issue.merged.readPaths,
  };
}
