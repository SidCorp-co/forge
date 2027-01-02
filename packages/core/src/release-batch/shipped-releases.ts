// The releases a project shipped, as Forge recorded them: a release-batch run whose finish reads
// `finished`, whose ship stamp is set, and whose `finish.commit` is the commit it shipped, as its
// finish named it, its deploy reported it or its agent attached it (`shipped-commit.ts`, ISS-1079).
// Read from Forge's own rows only; no source host is asked.

import { and, asc, eq, isNotNull, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pipelineRuns } from '../db/schema.js';
import { type ReleaseReadRun, releaseReadRuns } from '../pipeline/index.js';
import { reportedCommit } from './verify.js';
import { issueIdsOf, residueIdsOf } from './versions.js';

/** A release Forge verified shipping: the version it cut and the commit production served. */
export interface ShippedRelease {
  runId: string;
  version: string;
  commit: string;
}

/** A shipped release with the issues it carries (`versions.ts:issueIdsOf`) and when it was cut. */
export interface ShippedReleaseRun extends ShippedRelease {
  issueIds: string[];
  /** The roster issues it shipped the landing of and could not close (`versions.ts:residueIdsOf`); absent reads as none. */
  residueIds?: string[];
  cutAt: Date;
  /** The two keys of the run's record the tag the release holds is read from (`head-already-tagged.ts`, ISS-1645); never the whole document (ISS-2299). */
  tagRecord?: { tag?: unknown; tagOwed?: unknown };
}

/**
 * Releases that shipped, oldest first, each with the issues it carries. With `built`, only those
 * whose commit a deployment reporting `built` confirms (`verify.ts:deploymentConfirms`), asked of
 * the database, so a read of the one release a build is never reads every release's record. Without
 * it, they come from the project's release runs, one statement for every project (ISS-2304).
 */
export async function shippedReleaseRuns(
  projectId: string,
  opts: { built?: string | null } = {},
): Promise<ShippedReleaseRun[]> {
  const reading = opts.built === undefined ? undefined : reportedCommit(opts.built ?? '');
  if (reading === null) return [];
  const rows = reading
    ? await shippedRows(
        and(
          eq(pipelineRuns.projectId, projectId),
          sql`lower(btrim(${pipelineRuns.metadata} -> 'finish' ->> 'commit')) LIKE ${`${reading}%`}`,
        ) as SQL,
      )
    : shippedOf(await releaseReadRuns(projectId));
  return rows.flatMap((r) =>
    r.version && r.commit && /^[0-9a-f]{40}$/i.test(r.commit)
      ? [
          {
            runId: r.runId,
            version: r.version,
            commit: r.commit.toLowerCase(),
            issueIds: issueIdsOf((r.roster ?? {}) as Record<string, unknown>),
            residueIds: residueIdsOf((r.roster ?? {}) as Record<string, unknown>),
            cutAt: r.cutAt,
            tagRecord: r.tagRecord ?? {},
          },
        ]
      : [],
  );
}

/** {@link shippedRows} of one project, out of the release runs a read already holds (ISS-2304). */
function shippedOf(runs: readonly ReleaseReadRun[]) {
  return runs
    .flatMap((r) => {
      const finish = r.metadata.finish as { state?: unknown; commit?: unknown } | undefined;
      if (r.metadata.source !== 'release-batch' || finish?.state !== 'finished') return [];
      if (!r.releasedAt) return [];
      const { tag, tagOwed } = r.metadata;
      return [
        {
          releasedAt: r.releasedAt,
          runId: r.id,
          version: r.version,
          commit: typeof finish.commit === 'string' ? finish.commit : null,
          roster: r.roster,
          tagRecord: {
            ...(tag == null ? {} : { tag }),
            ...(tagOwed == null ? {} : { tagOwed }),
          },
          cutAt: r.createdAt,
        },
      ];
    })
    .sort(
      (a, b) => a.releasedAt.getTime() - b.releasedAt.getTime() || (a.runId < b.runId ? -1 : 1),
    );
}

/** The shipped release-batch runs `scope` admits, oldest shipped first. */
function shippedRows(scope: SQL) {
  return db
    .select({
      runId: pipelineRuns.id,
      projectId: pipelineRuns.projectId,
      version: pipelineRuns.releaseVersion,
      commit: sql<string | null>`${pipelineRuns.metadata} -> 'finish' ->> 'commit'`,
      roster: pipelineRuns.releaseRoster,
      tagRecord: sql<{
        tag?: unknown;
        tagOwed?: unknown;
      } | null>`jsonb_strip_nulls(jsonb_build_object('tag', ${pipelineRuns.metadata} -> 'tag', 'tagOwed', ${pipelineRuns.metadata} -> 'tagOwed'))`,
      cutAt: pipelineRuns.createdAt,
    })
    .from(pipelineRuns)
    .where(
      and(
        scope,
        sql`${pipelineRuns.metadata} ->> 'source' = 'release-batch'`,
        sql`${pipelineRuns.metadata} -> 'finish' ->> 'state' = 'finished'`,
        isNotNull(pipelineRuns.releaseVersion),
        isNotNull(pipelineRuns.releaseReleasedAt),
      ),
    )
    .orderBy(asc(pipelineRuns.releaseReleasedAt), asc(pipelineRuns.id));
}

const WHOLE = /^[0-9a-f]{40}$/i;
const MIN_ABBREVIATION = 7;

/**
 * The releases, oldest first, Forge recorded shipping at `sha`: whole, or an abbreviation of exactly
 * one release commit. Empty where none did, so a sentence about a served commit says what it is
 * (ISS-997) and never that no release shipped one a release did.
 */
export function releasesAt<R extends ShippedRelease>(sha: string, releases: readonly R[]): R[] {
  const s = sha.trim().toLowerCase();
  if (WHOLE.test(s)) return releases.filter((r) => r.commit === s);
  if (s.length < MIN_ABBREVIATION) return [];
  const named = releases.filter((r) => r.commit.startsWith(s));
  return new Set(named.map((r) => r.commit)).size === 1 ? named : [];
}

/**
 * The versions of the releases Forge recorded shipping at the whole commit `sha` that carry the issue
 * (ISS-1355): the releases a verdict judged at that build is weighed on, which the verdict door asks
 * so a verdict none of them would count is refused rather than kept for nothing. Empty where none
 * shipped there carrying it, as before any release exists.
 */
export async function releasesCarryingAt(
  issue: { id: string; projectId: string },
  sha: string,
): Promise<string[]> {
  const whole = sha.trim().toLowerCase();
  if (!WHOLE.test(whole)) return [];
  const runs = await shippedReleaseRuns(issue.projectId, { built: whole });
  return runs
    .filter((r) => r.commit === whole && r.issueIds.includes(issue.id))
    .map((r) => r.version);
}
