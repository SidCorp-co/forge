// ISS-2427 (REQ-168 BC-3, BC-4): a bound database's scheduled backups (created, listed, run, each
// run's result read) and a restore of one run into a scratch database. The binding is the scope: a
// database is one the binding names under `target.databases`, and a restore writes only into one
// marked `scratch` there, never into the database the backup was taken of. Each write passes the
// project's tier policy and is recorded as a production act naming the database. Authorisation is
// the route's (`deploys.run`).

import {
  buildResourceClient,
  type CoolifyBackupSchedule,
  type CoolifyBoundDatabase,
  type CoolifyConfig,
  type CoolifySecrets,
} from '../integrations/deploy/index.js';
import { buildContextFromBinding } from '../integrations/index.js';
import { requireAgentTier } from '../project-config/index.js';
import { type CoolifyIntegrationRow, refuseCoolify } from './coolify-commands.js';
import { requireIntegration } from './coolify-controls.js';
import { COOLIFY_TIER_GRANTORS, COOLIFY_UNNAMED } from './coolify-env.js';

interface Scope {
  projectId: string;
  integrationId?: string | undefined;
  /** A bound database's label or Coolify uuid. */
  database: string;
}

interface Actor {
  userId: string;
  agency?: string | undefined;
}

const RUNS_DOOR = 'GET /api/projects/:projectId/integrations/coolify/backups/:backup/runs';
const RESTORE_DOOR = 'GET /api/projects/:projectId/integrations/coolify/restores/:activityId';

const clientOf = (row: CoolifyIntegrationRow) =>
  buildResourceClient(buildContextFromBinding<CoolifyConfig, CoolifySecrets>(row.pair));

const describe = (d: CoolifyBoundDatabase) => `${d.label}=${d.resourceUuid}`;

/** The bound database a call names, by label or uuid; one the binding does not name is refused. */
export function boundDatabase(
  row: CoolifyIntegrationRow,
  asked: string,
  path = '/database',
): CoolifyBoundDatabase {
  const held = (row.config as CoolifyConfig | null)?.databases ?? [];
  const found = held.find((d) => d.label === asked || d.resourceUuid === asked);
  if (found) return found;
  throw refuseCoolify(
    'COOLIFY_DATABASE_NOT_BOUND',
    `database "${asked}" is none this project's Coolify binding ${row.id} names; it names ${held.map(describe).join(', ') || 'none'}. A project admin adds one under target.databases of the binding (PUT /api/projects/:projectId/bindings/${row.id}). Nothing was changed`,
    path,
  );
}

async function scoped(input: Scope) {
  const row = await requireIntegration(input);
  return { row, database: boundDatabase(row, input.database), client: clientOf(row) };
}

async function gate(
  input: Scope & Actor,
  row: CoolifyIntegrationRow,
  act: 'configure' | 'write',
  door: string,
  database: CoolifyBoundDatabase,
  detail: Record<string, string> = {},
): Promise<void> {
  await requireAgentTier(
    input.projectId,
    input.agency ?? 'unknown',
    { kind: 'environment', name: row.environment, unnamed: COOLIFY_UNNAMED },
    act,
    COOLIFY_TIER_GRANTORS,
    undefined,
    door,
    {
      resource: { kind: 'database', name: database.label },
      detail: {
        ref: `${door}:${database.resourceUuid}`,
        resourceUuid: database.resourceUuid,
        ...detail,
      },
    },
  );
}

const where = (row: CoolifyIntegrationRow, d: CoolifyBoundDatabase) => ({
  integrationId: row.id,
  database: { label: d.label, resourceUuid: d.resourceUuid, scratch: d.scratch === true },
});

function scheduleOf(schedules: CoolifyBackupSchedule[], backup: string, d: CoolifyBoundDatabase) {
  const found = schedules.find((s) => s.uuid === backup);
  if (found) return found;
  throw refuseCoolify(
    'COOLIFY_BACKUP_UNKNOWN',
    `backup ${backup} is no scheduled backup of database ${d.label}; it has ${schedules.map((s) => s.uuid).join(', ') || 'none'} (GET …/integrations/coolify/backups?database=${d.label})`,
    '/backup',
  );
}

/** The scheduled backups of a bound database, each with its runs and their results. */
export async function listCoolifyBackups(input: Scope) {
  const { row, database, client } = await scoped(input);
  return { ...where(row, database), backups: await client.backupSchedules(database.resourceUuid) };
}

export interface BackupCreateInput extends Scope, Actor {
  frequency: string;
  enabled?: boolean | undefined;
  databasesToBackup?: string | undefined;
  dumpAll?: boolean | undefined;
  runNow?: boolean | undefined;
  keepLocally?: { amount?: number | undefined; days?: number | undefined } | undefined;
  timeoutSeconds?: number | undefined;
}

/** Schedule a backup of a bound database; `runNow` takes the first one at once. */
export async function createCoolifyBackup(input: BackupCreateInput) {
  const { row, database, client } = await scoped(input);
  await gate(input, row, 'configure', 'coolify.backup.create', database, {
    frequency: input.frequency,
  });
  const body = Object.fromEntries(
    Object.entries({
      frequency: input.frequency,
      enabled: input.enabled ?? true,
      databases_to_backup: input.databasesToBackup,
      dump_all: input.dumpAll,
      backup_now: input.runNow,
      database_backup_retention_amount_locally: input.keepLocally?.amount,
      database_backup_retention_days_locally: input.keepLocally?.days,
      timeout: input.timeoutSeconds,
    }).filter(([, v]) => v !== undefined),
  ) as { frequency: string };
  const { uuid } = await client.createBackupSchedule(database.resourceUuid, body);
  return {
    ...where(row, database),
    backup: { uuid, frequency: input.frequency, runNow: input.runNow === true },
    next: `read its runs at ${RUNS_DOOR}?database=${database.label}`,
  };
}

/** Take one backup of a schedule now. */
export async function runCoolifyBackup(input: Scope & Actor & { backup: string }) {
  const { row, database, client } = await scoped(input);
  scheduleOf(await client.backupSchedules(database.resourceUuid), input.backup, database);
  await gate(input, row, 'write', 'coolify.backup.run', database, { backup: input.backup });
  await client.runBackupNow(database.resourceUuid, input.backup);
  return {
    ...where(row, database),
    backup: input.backup,
    queued: true,
    next: `Coolify takes it now: read its result at ${RUNS_DOOR}?database=${database.label}`,
  };
}

/** The runs of one schedule, newest first, each with its status, file and size. */
export async function listCoolifyBackupRuns(input: Scope & { backup: string }) {
  const { row, database, client } = await scoped(input);
  return {
    ...where(row, database),
    backup: input.backup,
    runs: await client.backupRuns(database.resourceUuid, input.backup),
  };
}

export interface RestoreInput extends Scope, Actor {
  backup: string;
  run: string;
  /** The scratch database restored into, by label or uuid. */
  into: string;
  postgresDatabase?: string | undefined;
  createDatabase?: boolean | undefined;
}

function scratchOf(row: CoolifyIntegrationRow, source: CoolifyBoundDatabase, asked: string) {
  const into = boundDatabase(row, asked, '/into');
  if (into.resourceUuid === source.resourceUuid) {
    throw refuseCoolify(
      'COOLIFY_RESTORE_NOT_SCRATCH',
      `into names ${into.label}, the database the backup was taken of: a restore writes only into a scratch database, never its source. Nothing was restored`,
      '/into',
    );
  }
  if (into.scratch !== true) {
    throw refuseCoolify(
      'COOLIFY_RESTORE_NOT_SCRATCH',
      `database ${into.label} is bound without \`scratch: true\`, so a restore may not write into it; scratch ones of this binding: ${
        ((row.config as CoolifyConfig | null)?.databases ?? [])
          .filter((d) => d.scratch === true)
          .map(describe)
          .join(', ') || 'none'
      }. Nothing was restored`,
      '/into',
    );
  }
  return into;
}

/** Restore one backup run of a bound database into a scratch database the binding names. */
export async function restoreCoolifyBackup(input: RestoreInput) {
  const { row, database: source, client } = await scoped(input);
  const into = scratchOf(row, source, input.into);
  const schedule = scheduleOf(
    await client.backupSchedules(source.resourceUuid),
    input.backup,
    source,
  );
  const run = (await client.backupRuns(source.resourceUuid, input.backup)).find(
    (r) => r.uuid === input.run,
  );
  if (run?.status !== 'success' || !run.filename || !schedule.localFileKept) {
    throw refuseCoolify(
      'COOLIFY_BACKUP_RUN_UNKNOWN',
      !run
        ? `run ${input.run} is none of backup ${input.backup}'s runs (${RUNS_DOOR})`
        : !schedule.localFileKept
          ? `backup ${input.backup} keeps no local file (its local copy is deleted after the S3 upload), so run ${input.run} has no file on the server to restore from`
          : `run ${input.run} did not succeed (status ${run.status ?? 'unknown'}), so it has no file to restore`,
      '/run',
    );
  }
  const [from, to] = await Promise.all([
    client.databaseSummary(source.resourceUuid),
    client.databaseSummary(into.resourceUuid),
  ]);
  if (from.serverUuid && to.serverUuid && from.serverUuid !== to.serverUuid) {
    throw refuseCoolify(
      'COOLIFY_RESTORE_ACROSS_SERVERS',
      `the backup file is on server ${from.serverUuid} and scratch database ${into.label} runs on ${to.serverUuid}; bind a scratch database on the backup's server. Nothing was restored`,
      '/into',
    );
  }
  await gate(input, row, 'write', 'coolify.backup.restore', into, {
    from: source.label,
    run: input.run,
  });
  const started = await client.importDatabase(into.resourceUuid, {
    source: 'server',
    path: run.filename,
    ...(input.postgresDatabase ? { postgres_database: input.postgresDatabase } : {}),
    ...(input.createDatabase ? { create_database: true } : {}),
  });
  return {
    integrationId: row.id,
    from: {
      label: source.label,
      resourceUuid: source.resourceUuid,
      backup: input.backup,
      run: input.run,
    },
    into: { label: into.label, resourceUuid: into.resourceUuid },
    activityId: started.id,
    status: started.status,
    next: `read whether it succeeded at ${RESTORE_DOOR}?into=${into.label}`,
  };
}

/** Whether a restore into a scratch database succeeded: `null` while Coolify still runs it. */
export async function readCoolifyRestore(
  input: Omit<Scope, 'database'> & { into: string; activityId: number },
) {
  const row = await requireIntegration(input);
  const into = boundDatabase(row, input.into, '/into');
  const reading = await clientOf(row).importReading(into.resourceUuid, input.activityId);
  const settled = reading.status !== null && !['queued', 'in_progress'].includes(reading.status);
  return {
    integrationId: row.id,
    into: { label: into.label, resourceUuid: into.resourceUuid },
    ...reading,
    succeeded: settled
      ? reading.status === 'finished' && (reading.exitCode === null || reading.exitCode === 0)
      : null,
  };
}
