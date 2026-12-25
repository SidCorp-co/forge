// The release runs a release read reads (ISS-2299): every run wearing a version, read once a request
// with only the metadata keys some release reader reads. A run's metadata also keeps what nothing
// here reads, its kept range above all (`release-batch/shipped-range.ts`, read by its own
// `metadata -> 'range'`), at about 16 KB a run on forge; reading it whole for each of a thousand runs,
// three times a list, was most of what a release list allocated.

import { type SQL, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { db } from '../db/client.js';
import { perProjectRead } from '../db/read-memo.js';

/**
 * Every key of a release run's metadata a release reader reads off the run a release read hands it
 * (`release-batch/version-rule.ts`, `release-cuts.ts`, `release-read.ts:runPart`, `versions.ts`,
 * `released-line.ts`, `release-sites.ts`, `release-turn-facts.ts`, …). A reader asking any other key
 * of such a run is refused by name (`releaseReadMetadata`), never answered `undefined`: the key goes
 * here, or the reader reads it by its own statement as `shipped-range.ts` reads `range`.
 */
export const RELEASE_READ_KEYS = [
  'abort',
  'account',
  'approvalsWithdrawn',
  'awaiting',
  'branch',
  'carried',
  'carriedClosed',
  'commit',
  'changeRequests',
  'cutAs',
  'deployPlanned',
  'failure',
  'finish',
  'gateStatus',
  'identity',
  'issueIds',
  'issues',
  'lateMarks',
  'method',
  'naming',
  'note',
  'postDeploy',
  'promotePlanned',
  'promotion',
  'providerLiveGateOff',
  'releaseRunner',
  'repair',
  'roster',
  'rosterClosed',
  'rosterJoined',
  'rosterJudgement',
  'rosterRefused',
  'rosterSuperseded',
  'rosterUnclosed',
  'shippedFailing',
  'shippedInCorrections',
  'sites',
  'source',
  'standing',
  'tag',
  'tagOwed',
  'targets',
  'unapproved',
  'verification',
  'versionCut',
  '__forge_deploy_confirm',
  '__forge_prod_deploy_gate',
  '__forge_prod_deploy_go',
] as const;

const READ_KEYS: ReadonlySet<string> = new Set(RELEASE_READ_KEYS);

/** The metadata of `column`'s run, only its `RELEASE_READ_KEYS`, picked in one pass over the stored value. */
export function releaseReadMetadataSql(column: SQL): SQL {
  return sql`(SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
    FROM jsonb_each(${column}) e WHERE e.key IN (${sql.join(
      RELEASE_READ_KEYS.map((k) => sql`${k}::text`),
      sql`, `,
    )}))`;
}

// what a test, a logger or a promise check asks of any object without naming a stored key
const ASKED_OF_ANY = new Set([
  'toJSON',
  'then',
  'nodeType',
  'asymmetricMatch',
  'tagName',
  'length',
]);

function unread(key: string | symbol): key is string {
  return (
    typeof key === 'string' &&
    !READ_KEYS.has(key) &&
    !(key in Object.prototype) &&
    !ASKED_OF_ANY.has(key) &&
    !key.startsWith('@@') &&
    !key.startsWith('$$')
  );
}

function refused(key: string): Error {
  return new Error(
    `metadata.${key} was read off a release run a release read selected with only the keys its ` +
      `readers read (pipeline/release-read-runs.ts:RELEASE_READ_KEYS), so it would read as absent ` +
      `whatever the run holds: add \`${key}\` there, or read it by its own statement`,
  );
}

/** A release run's picked metadata, refusing by name a key it was not picked with. */
export function releaseReadMetadata(picked: unknown): Record<string, unknown> {
  const held = (picked ?? {}) as Record<string, unknown>;
  return new Proxy(held, {
    get(target, key, receiver) {
      if (unread(key)) throw refused(key);
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      if (unread(key)) throw refused(key);
      return Reflect.has(target, key);
    },
  });
}

/** One run wearing a release version, as a release read reads it. */
export interface ReleaseReadRun {
  id: string;
  projectId: string;
  version: string;
  status: string;
  startedAt: Date;
  endedAt: Date | null;
  releasedAt: Date | null;
  /** Only its `RELEASE_READ_KEYS` (`releaseReadMetadata`). */
  metadata: Record<string, unknown>;
  /** A release job of it was ever taken by a box (dispatched, or held by a master). */
  reachedBox: boolean;
  /** It has a release job at all. */
  hasJob: boolean;
}

type Row = {
  id: string;
  project_id: string;
  release_version: string;
  status: string;
  started_at: Date | string;
  finished_at: Date | string | null;
  release_released_at: Date | string | null;
  metadata: Record<string, unknown> | null;
  reached_box: boolean;
  has_job: boolean;
};

async function readRows(executor: Pick<Tx, 'execute'>, where: SQL): Promise<Row[]> {
  return [
    ...(await executor.execute<Row>(sql`
      SELECT r.id, r.project_id, r.release_version, r.status, r.started_at, r.finished_at,
             r.release_released_at, ${releaseReadMetadataSql(sql`r.metadata`)} AS metadata,
             EXISTS (SELECT 1 FROM jobs j WHERE j.pipeline_run_id = r.id
                       AND (j.dispatched_at IS NOT NULL OR j.held_by IS NOT NULL)) AS reached_box,
             EXISTS (SELECT 1 FROM jobs j WHERE j.pipeline_run_id = r.id) AS has_job
        FROM pipeline_runs r
       WHERE ${where}
         AND r.release_version IS NOT NULL
       ORDER BY r.project_id, r.started_at, r.id`)),
  ];
}

const date = (v: Date | string | null): Date | null => (v === null ? null : new Date(v));

function runOf(r: Row): ReleaseReadRun {
  return {
    id: r.id,
    projectId: r.project_id,
    version: r.release_version,
    status: r.status,
    startedAt: new Date(r.started_at),
    endedAt: date(r.finished_at),
    releasedAt: date(r.release_released_at),
    metadata: releaseReadMetadata(r.metadata),
    reachedBox: r.reached_box,
    hasJob: r.has_job,
  };
}

/**
 * Every run of the project wearing a release version, oldest first: once a request, every project a
 * read weighs in one statement (`db/read-memo.ts:perProjectRead`). The lineage, the stamped releases
 * and the release list each take theirs from it.
 */
export function releaseReadRuns(projectId: string): Promise<ReleaseReadRun[]> {
  return perProjectRead(
    'releaseReadRuns',
    projectId,
    (ids) =>
      readRows(
        db,
        sql`r.project_id IN (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      ),
    (r) => r.project_id,
    (rows) => rows.map(runOf),
  );
}

/** The runs wearing a release version that `where` (over `pipeline_runs r`) picks, read by `executor`: a write's own read. */
export async function releaseReadRunsWhere(
  executor: Pick<Tx, 'execute'>,
  where: SQL,
): Promise<ReleaseReadRun[]> {
  return (await readRows(executor, where)).map(runOf);
}

/** Whether a run is a release's own: cut by a release batch, or recorded (`release-batch/recorded-landing.ts`). */
export const isReleaseRun = (run: Pick<ReleaseReadRun, 'metadata'>): boolean =>
  run.metadata.source === 'release-batch' || run.metadata.source === 'release-record';
