// ISS-2299: a release read takes the project's release runs once a request, with only the metadata keys its readers read.
import { type SQL, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { db } from '../db/client.js';
import { perProjectRead } from '../db/read-memo.js';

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
  'siteCorrections',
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

export function releaseReadMetadataSql(column: SQL): SQL {
  return sql`(SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
    FROM jsonb_each(${column}) e WHERE e.key IN (${sql.join(
      RELEASE_READ_KEYS.map((k) => sql`${k}::text`),
      sql`, `,
    )}))`;
}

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

export interface ReleaseReadRun {
  id: string;
  projectId: string;
  version: string;
  status: string;
  startedAt: Date;
  endedAt: Date | null;
  releasedAt: Date | null;
  metadata: Record<string, unknown>;
  /** The `release_roster` column: the issues the run carries, as it is stored. */
  roster: unknown;
  createdAt: Date;
  reachedBox: boolean;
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
  release_roster: unknown;
  created_at: Date | string;
  reached_box: boolean;
  has_job: boolean;
};

async function readRows(executor: Pick<Tx, 'execute'>, where: SQL): Promise<Row[]> {
  return [
    ...(await executor.execute<Row>(sql`
      SELECT r.id, r.project_id, r.release_version, r.status, r.started_at, r.finished_at,
             r.release_released_at, ${releaseReadMetadataSql(sql`r.metadata`)} AS metadata,
             r.release_roster, r.created_at,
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
    roster: r.release_roster,
    createdAt: new Date(r.created_at),
    reachedBox: r.reached_box,
    hasJob: r.has_job,
  };
}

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

export async function releaseReadRunsWhere(
  executor: Pick<Tx, 'execute'>,
  where: SQL,
): Promise<ReleaseReadRun[]> {
  return (await readRows(executor, where)).map(runOf);
}

/** What `metadata.source` reads on the run a recorded release writes, landing or performed by hand. */
export const RELEASE_RECORD_SOURCE = 'release-record';

export const isReleaseSourceRun = (run: Pick<ReleaseReadRun, 'metadata'>): boolean =>
  run.metadata.source === 'release-batch' || run.metadata.source === RELEASE_RECORD_SOURCE;
