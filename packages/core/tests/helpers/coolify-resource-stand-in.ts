// ISS-2427: a stand-in Coolify answering the template, settings, backup, restore and deploy calls as 4.7.13 does.

import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Doc } from './ecosystem-world.js';

export const SRV = { uuid: 'srvone00000000000000000a', name: 'srv-one' };
export const DEST = 'destone0000000000000000a';
export const CRM = 'crmapp00000000000000000a';
export const STRANGER_APP = 'otherapp000000000000000a';
export const PG = 'pgmain00000000000000000a';
export const SCRATCH = 'pgscratch000000000000000';
export const SPARE = 'pgspare00000000000000000';
export const FAR_SCRATCH = 'pgfarscratch000000000000';
export const STRANGER_DB = 'otherdb00000000000000000';

export const calls: { method: string; path: string; body: Doc }[] = [];
export const apps = new Map<string, Doc>();
export const deployed: string[] = [];
const schedules = new Map<string, Doc[]>();
export const standIn: {
  seq: number;
  hostile: ((path: string, res: ServerResponse) => boolean) | null;
  conflictOn: string | null;
} = { seq: 0, hostile: null, conflictOn: null };

const dbServer = (uuid: string) => (uuid === FAR_SCRATCH ? 'srvfar00000000000000000a' : SRV.uuid);

function answerDatabase(method: string, path: string, body: Doc): [number, unknown] | null {
  const m = /^\/api\/v1\/databases\/([^/]+)(\/.*)?$/.exec(path);
  if (!m)
    return method === 'GET' && path === '/api/v1/databases'
      ? [200, [PG, SCRATCH, SPARE, FAR_SCRATCH, STRANGER_DB].map((uuid) => ({ uuid }))]
      : null;
  const [, db = '', rest = ''] = m;
  if (method === 'GET' && rest === '') {
    return [
      200,
      {
        uuid: db,
        name: db,
        database_type: 'standalone-postgresql',
        postgres_password: 'planted-pg-password',
        destination: { uuid: 'd', server: { uuid: dbServer(db) } },
      },
    ];
  }
  const held = schedules.get(db) ?? [];
  schedules.set(db, held);
  if (rest === '/backups' && method === 'GET') return [200, held];
  if (rest === '/backups' && method === 'POST') {
    standIn.seq += 1;
    const uuid = `bk-${standIn.seq}`;
    held.push({ uuid, frequency: body.frequency, enabled: true, executions: [] });
    return [201, { uuid, message: 'Backup configuration created successfully.' }];
  }
  const run = /^\/backups\/([^/]+)(\/executions)?$/.exec(rest);
  if (run) {
    const schedule = held.find((s) => s.uuid === run[1]);
    if (!schedule) return [404, { message: 'Backup configuration not found.' }];
    if (method === 'PATCH' && body.backup_now === true) {
      standIn.seq += 1;
      schedule.executions.unshift({
        uuid: `ex-${standIn.seq}`,
        status: 'success',
        filename: `/data/coolify/backups/${db}/pg-dump-${standIn.seq}.dmp`,
        size: 2048,
        created_at: '2027-01-02T04:00:00Z',
        message: 'planted-run-output',
      });
      return [200, { message: 'updated' }];
    }
    if (method === 'GET' && run[2]) return [200, { executions: schedule.executions }];
  }
  if (rest === '/imports' && method === 'POST')
    return [202, { id: 7, status: 'queued', message: 'Database import queued.' }];
  if (rest === '/imports/7' && method === 'GET')
    return [
      200,
      {
        id: 7,
        status: 'finished',
        exit_code: 0,
        output: 'planted-import-output',
        finished_at: '2027-01-02T04:05:00Z',
      },
    ];
  return null;
}

const RELATION = [
  'rolling_update_drain_seconds',
  'stop_grace_period',
  'is_consistent_container_name_enabled',
];

/** Coolify 4.7.13 answers an application with its `settings` relation loaded, these three inside it. */
function applicationAnswer(uuid: string): Doc {
  const { flat, ...held } = apps.get(uuid) ?? {};
  if (flat) return { uuid, ...held };
  const top = Object.fromEntries(Object.entries(held).filter(([k]) => !RELATION.includes(k)));
  const settings = Object.fromEntries(Object.entries(held).filter(([k]) => RELATION.includes(k)));
  return { uuid, ...top, settings: { id: 1, ...settings } };
}

function answer(method: string, path: string, body: Doc): [number, unknown] {
  if (method === 'GET' && path === '/api/v1/servers') return [200, [SRV]];
  if (method === 'GET' && path === '/api/v1/applications') {
    return [200, [...apps.keys()].map((uuid) => ({ uuid, name: apps.get(uuid)?.name }))];
  }
  const app = /^\/api\/v1\/applications\/([^/]+)(\/.*)?$/.exec(path);
  if (app) {
    const [, uuid = '', rest = ''] = app;
    if (method === 'GET' && rest === '/destinations') {
      return [200, [{ uuid: DEST, name: 'coolify', server_uuid: SRV.uuid, is_primary: true }]];
    }
    if (method === 'POST' && rest === '/clone') {
      standIn.seq += 1;
      const made = `clone${String(standIn.seq).padStart(19, '0')}`;
      apps.set(made, { ...apps.get(uuid), name: body.name });
      return [201, { uuid: made, message: 'Application cloned.' }];
    }
    if (method === 'PATCH' && rest === '') {
      if (standIn.conflictOn === uuid)
        return [409, { message: 'Domain conflicts with another app.' }];
      const { domains, ...rest2 } = body;
      apps.set(uuid, {
        ...apps.get(uuid),
        ...rest2,
        ...(domains === undefined ? {} : { fqdn: domains }),
      });
      return [200, { uuid }];
    }
    if (method === 'GET' && rest === '') return [200, applicationAnswer(uuid)];
  }
  return answerDatabase(method, path, body) ?? [404, { message: 'not found' }];
}

export async function startCoolifyStandIn(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += String(chunk);
    });
    req.on('end', () => {
      const url = new URL(String(req.url), 'http://coolify');
      const method = String(req.method);
      const body = raw ? (JSON.parse(raw) as Doc) : {};
      calls.push({ method, path: url.pathname, body });
      if (standIn.hostile?.(url.pathname, res)) return;
      const uuid = url.searchParams.get('uuid');
      if (method === 'POST' && url.pathname === '/api/v1/deploy' && uuid) deployed.push(uuid);
      const [status, out] =
        method === 'POST' && url.pathname === '/api/v1/deploy'
          ? [
              200,
              {
                deployments: [
                  { message: 'queued', resource_uuid: uuid, deployment_uuid: `dep-${uuid}` },
                ],
              },
            ]
          : answer(method, url.pathname, body);
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(out));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
