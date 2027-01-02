// ISS-2427 (REQ-168): the Coolify v4 calls that template an application from a bound one, set its
// health check and rolling replace, and schedule, run and restore a bound database's backups. Each
// is one documented route of Coolify's API (openapi.json of coollabsio/coolify v4.x); Coolify's
// answer is parsed here to the fields a door hands on, so a password, a connection URL or a backup
// run's output (`message`) never leaves this file.

import { isPreviousCredentialValid } from '../../index.js';
import { CoolifyApiError, CoolifyClient } from './client.js';
import type { CoolifyConfig, CoolifySecrets } from './types.js';

export interface CoolifyDestination {
  uuid: string;
  serverUuid: string | null;
  primary: boolean;
}

export interface CoolifyDatabaseSummary {
  uuid: string;
  name: string | null;
  type: string | null;
  status: string | null;
  serverUuid: string | null;
}

export interface CoolifyBackupRun {
  uuid: string;
  status: string | null;
  filename: string | null;
  size: number | null;
  createdAt: string | null;
}

export interface CoolifyBackupSchedule {
  uuid: string;
  frequency: string | null;
  enabled: boolean;
  saveS3: boolean;
  localFileKept: boolean;
  databasesToBackup: string | null;
  dumpAll: boolean;
  runs: CoolifyBackupRun[];
}

export interface CoolifyImportReading {
  id: number;
  status: string | null;
  exitCode: number | null;
  finishedAt: string | null;
}

/** The settings an application's health check and rolling replace read at. */
export const APPLICATION_SETTING_FIELDS = [
  'health_check_enabled',
  'health_check_path',
  'health_check_port',
  'health_check_host',
  'health_check_method',
  'health_check_return_code',
  'health_check_scheme',
  'health_check_response_text',
  'health_check_interval',
  'health_check_timeout',
  'health_check_retries',
  'health_check_start_period',
  'rolling_update_drain_seconds',
  'stop_grace_period',
  'is_consistent_container_name_enabled',
  'ports_mappings',
  'fqdn',
] as const;

export type ApplicationSettings = Partial<
  Record<(typeof APPLICATION_SETTING_FIELDS)[number], string | number | boolean | null>
>;

/** The body `PATCH /api/v1/applications/{uuid}` takes for the fields a door sets. */
export type ApplicationPatch = Partial<
  Record<
    | Exclude<(typeof APPLICATION_SETTING_FIELDS)[number], 'fqdn'>
    | 'domains'
    | 'force_domain_override',
    string | number | boolean
  >
>;

export interface BackupScheduleBody {
  frequency: string;
  enabled?: boolean;
  databases_to_backup?: string;
  dump_all?: boolean;
  backup_now?: boolean;
  database_backup_retention_amount_locally?: number;
  database_backup_retention_days_locally?: number;
  timeout?: number;
}

export interface ImportBody {
  source: 'server';
  path: string;
  postgres_database?: string;
  create_database?: boolean;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const list = (v: unknown): Record<string, unknown>[] =>
  (Array.isArray(v) ? v : []).filter(
    (x): x is Record<string, unknown> => typeof x === 'object' && x !== null,
  );
const app = (uuid: string) => `/api/v1/applications/${encodeURIComponent(uuid)}`;
const database = (uuid: string) => `/api/v1/databases/${encodeURIComponent(uuid)}`;

function runOf(raw: Record<string, unknown>): CoolifyBackupRun | null {
  const uuid = str(raw.uuid);
  if (!uuid) return null;
  return {
    uuid,
    status: str(raw.status),
    filename: str(raw.filename),
    size: num(raw.size),
    createdAt: str(raw.created_at),
  };
}

const runsOf = (v: unknown) => list(v).flatMap((r) => runOf(r) ?? []);

function serverOfDatabase(raw: Record<string, unknown>): string | null {
  const destination = (raw.destination ?? null) as Record<string, unknown> | null;
  if (!destination) return null;
  const server = (destination.server ?? null) as Record<string, unknown> | null;
  return str(destination.server_uuid) ?? str(server?.uuid);
}

export class CoolifyResourceClient extends CoolifyClient {
  /** `GET /applications/{uuid}/destinations`: the primary destination first, with its server. */
  async applicationDestinations(uuid: string): Promise<CoolifyDestination[]> {
    const answer = await this.request<unknown>('GET', `${app(uuid)}/destinations`);
    return list(answer).flatMap((d) => {
      const id = str(d.uuid);
      return id
        ? [{ uuid: id, serverUuid: str(d.server_uuid), primary: d.is_primary === true }]
        : [];
    });
  }

  /** `POST /applications/{uuid}/clone`: build pack, settings, health check, variables and domains copied. */
  async cloneApplication(uuid: string, body: { destination_uuid: string; name: string }) {
    const answer = await this.request<unknown>('POST', `${app(uuid)}/clone`, {
      ...body,
      clone_volumes: false,
    });
    const created = str((answer as { uuid?: unknown } | null)?.uuid);
    if (!created) {
      throw new CoolifyApiError(200, '', 'Coolify answered a clone with no uuid');
    }
    return { uuid: created };
  }

  async applicationSettings(uuid: string): Promise<ApplicationSettings> {
    const raw = ((await this.request<unknown>('GET', app(uuid))) ?? {}) as Record<string, unknown>;
    const out: ApplicationSettings = {};
    for (const key of APPLICATION_SETTING_FIELDS) {
      const v = raw[key];
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) {
        out[key] = v;
      }
    }
    return out;
  }

  async updateApplication(uuid: string, patch: ApplicationPatch): Promise<void> {
    await this.request<unknown>('PATCH', app(uuid), patch);
  }

  /** `GET /databases/{uuid}`: its type, status and server; never its password or URL. */
  async databaseSummary(uuid: string): Promise<CoolifyDatabaseSummary> {
    const raw = ((await this.request<unknown>('GET', database(uuid))) ?? {}) as Record<
      string,
      unknown
    >;
    return {
      uuid,
      name: str(raw.name),
      type: str(raw.database_type),
      status: str(raw.status),
      serverUuid: serverOfDatabase(raw),
    };
  }

  async listDatabaseUuids(): Promise<string[]> {
    return list(await this.request<unknown>('GET', '/api/v1/databases')).flatMap(
      (d) => str(d.uuid) ?? [],
    );
  }

  /** `GET /databases/{uuid}/backups`: each schedule with its runs, the runs' output left out. */
  async backupSchedules(uuid: string): Promise<CoolifyBackupSchedule[]> {
    const answer = await this.request<unknown>('GET', `${database(uuid)}/backups`);
    return list(answer).flatMap((b) => {
      const id = str(b.uuid);
      if (!id) return [];
      return [
        {
          uuid: id,
          frequency: str(b.frequency),
          enabled: b.enabled === true,
          saveS3: b.save_s3 === true,
          localFileKept: b.disable_local_backup !== true,
          databasesToBackup: str(b.databases_to_backup),
          dumpAll: b.dump_all === true,
          runs: runsOf(b.executions),
        },
      ];
    });
  }

  async createBackupSchedule(uuid: string, body: BackupScheduleBody): Promise<{ uuid: string }> {
    const answer = await this.request<unknown>('POST', `${database(uuid)}/backups`, body);
    const created = str((answer as { uuid?: unknown } | null)?.uuid);
    if (!created) {
      throw new CoolifyApiError(201, '', 'Coolify answered a backup create with no uuid');
    }
    return { uuid: created };
  }

  /** `PATCH …/backups/{backup}` with `backup_now`: Coolify takes one backup at once. */
  async runBackupNow(uuid: string, backupUuid: string): Promise<void> {
    await this.request<unknown>(
      'PATCH',
      `${database(uuid)}/backups/${encodeURIComponent(backupUuid)}`,
      { backup_now: true },
    );
  }

  async backupRuns(uuid: string, backupUuid: string): Promise<CoolifyBackupRun[]> {
    const answer = await this.request<unknown>(
      'GET',
      `${database(uuid)}/backups/${encodeURIComponent(backupUuid)}/executions`,
    );
    return runsOf((answer as { executions?: unknown } | null)?.executions);
  }

  /** `POST /databases/{uuid}/imports`: Coolify queues the restore and names its activity. */
  async importDatabase(uuid: string, body: ImportBody): Promise<CoolifyImportReading> {
    const answer = ((await this.request<unknown>('POST', `${database(uuid)}/imports`, body)) ??
      {}) as Record<string, unknown>;
    const id = num(answer.id);
    if (id === null) {
      throw new CoolifyApiError(202, '', 'Coolify answered an import with no activity id');
    }
    return { id, status: str(answer.status), exitCode: null, finishedAt: null };
  }

  /** `GET /databases/{uuid}/imports/{activity}`: its status and exit code; its output left out. */
  async importReading(uuid: string, activityId: number): Promise<CoolifyImportReading> {
    const raw = ((await this.request<unknown>(
      'GET',
      `${database(uuid)}/imports/${encodeURIComponent(String(activityId))}`,
    )) ?? {}) as Record<string, unknown>;
    return {
      id: num(raw.id) ?? activityId,
      status: str(raw.status),
      exitCode: num(raw.exit_code),
      finishedAt: str(raw.finished_at),
    };
  }
}

export function buildResourceClient(ctx: {
  config: CoolifyConfig;
  secrets: CoolifySecrets;
}): CoolifyResourceClient {
  const previous =
    ctx.secrets.previousApiToken && isPreviousCredentialValid(ctx.secrets)
      ? { previousApiToken: ctx.secrets.previousApiToken }
      : {};
  return new CoolifyResourceClient({
    baseUrl: ctx.config.baseUrl,
    apiToken: ctx.secrets.apiToken,
    ...previous,
  });
}
