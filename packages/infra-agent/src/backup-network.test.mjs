// @direct-test-of packages/infra-agent/src/backup-network.mjs
// @direct-test-of packages/infra-agent/src/backup.mjs
// @direct-test-of packages/infra-agent/src/config.mjs

import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { coolifyActions } from './coolify.mjs';
import { parseConfig } from './config.mjs';

const MINE = 'mine1234abcd5678efgh9012';
const PASSWORD = 'S3cr3t-Pw-9f2k';
const URL_VALUE = `postgres://app:${PASSWORD}@db.example.test:5432/stg_hrm?sslmode=require`;
const DIGEST = (n) => `postgres:${n}-alpine@sha256:${String(n).padStart(2, '0').repeat(32)}`;
const NAME = `${MINE}-20261215T095954`;

function world({ serverNum = '160004', images = { 15: DIGEST(15), 16: DIGEST(16), 17: DIGEST(17) }, env = `PATH=/bin\nDATABASE_URL=${URL_VALUE}\nOTHER=1\n`, dumpFails = null, network = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bkn-'));
  const argvs = [];
  const envs = [];
  const logged = [];
  const server = { name: 'stg', kind: 'coolify', environment: 'stg', targets: [MINE], url: 'https://coolify.test', tokenEnv: 'CT', shell: {}, backupDir: dir, ...(network ? { backupNetwork: { dockerHost: 'unix:///run/dump.sock', images } } : {}) };
  const ctx = {
    server, params: { target: MINE, db: 'stg_hrm' }, mode: 'immediate', env: { CT: 'tok' }, now: () => new Date(0),
    run: async (file, args, opts) => {
      argvs.push([file, ...args]);
      envs.push(opts?.env ?? {});
      if (args[0] === 'ps') return { code: 0, stdout: args.includes('label=coolify.type=database') ? '' : NAME, stderr: '' };
      if (args.includes('pg_dump') && args.includes('--version')) return { code: 126, stdout: '', stderr: 'executable file not found' };
      if (args[0] === 'inspect') return { code: 0, stdout: env, stderr: '' };
      if (args.some((a) => a.includes('server_version_num'))) return { code: 0, stdout: `${serverNum}\n`, stderr: '' };
      if (args.includes('pg_restore')) return { code: 0, stdout: '1; table a\n2; table b\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
    toFile: async (file, args, path, opts) => {
      argvs.push([file, ...args]);
      envs.push(opts?.env ?? {});
      if (dumpFails) { writeFileSync(path, ''); return { code: 1, bytes: 0, sha256: '0'.repeat(64), stderr: dumpFails }; }
      writeFileSync(path, `PGDMP${'x'.repeat(37)}`);
      return { code: 0, bytes: 42, sha256: 'f'.repeat(64), stderr: '' };
    },
    digest: async () => ({ bytes: 42, sha256: 'f'.repeat(64) }),
    log: (l) => logged.push(l),
  };
  return { ctx, dir, argvs, envs, logged };
}

const everythingSaid = (w, extra = []) => JSON.stringify([w.argvs, w.logged, ...extra]);
const filesIn = (dir) => readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');

describe('a database the app reaches over the network is dumped from a pinned client image', () => {
  it('reads the server major, runs that major image on the app network, and keeps size, sha256 and read-back', async () => {
    const w = world();
    const r = await coolifyActions.backup_db(w.ctx);
    expect(r.ok).toBe(true);
    expect(r.after).toMatchObject({ bytes: 42, sha256: 'f'.repeat(64), entries: 2 });
    const dump = w.argvs.find((a) => a.some((x) => x.includes('exec pg_dump')));
    expect(dump).toEqual(expect.arrayContaining(['run', '--rm', '--network', `container:${NAME}`, '-e', 'DATABASE_URL', DIGEST(16)]));
    expect(w.argvs.find((a) => a.includes('pg_restore'))).toEqual(expect.arrayContaining(['run', '--rm', '-i', DIGEST(16), 'pg_restore', '-l']));
    const probe = w.argvs.find((a) => a.some((x) => x.includes('server_version_num')));
    expect(probe).toContain(DIGEST(17));
  });

  it('a major the machine did not pin is refused by name, never replaced by another', async () => {
    const w = world({ serverNum: '140011' });
    await expect(coolifyActions.backup_db(w.ctx)).rejects.toThrow(/AGENT_PG_CLIENT_IMAGE_UNPINNED.*PostgreSQL 14/);
    expect(readdirSync(w.dir)).toEqual([]);
  });

  it('a machine declaring no backupNetwork is refused by name, naming why', async () => {
    const w = world({ network: false });
    await expect(coolifyActions.backup_db(w.ctx)).rejects.toThrow(/AGENT_BACKUP_NETWORK_UNDECLARED.*allows no container to be created/);
  });

  it('refuses an app with no DATABASE_URL, a non-postgres URL and another database than the one named', async () => {
    await expect(coolifyActions.backup_db(world({ env: 'PATH=/bin\n' }).ctx)).rejects.toThrow(/AGENT_BACKUP_DATABASE_URL_MISSING/);
    await expect(coolifyActions.backup_db(world({ env: 'DATABASE_URL=mysql://u:p@h/db\n' }).ctx)).rejects.toThrow(/AGENT_BACKUP_DATABASE_URL_UNSUPPORTED/);
    const w = world();
    w.ctx.params = { target: MINE, db: 'other' };
    await expect(coolifyActions.backup_db(w.ctx)).rejects.toThrow(/AGENT_BACKUP_DB_MISMATCH.*stg_hrm/);
  });

  it('the URL is in no argv, result, log, error or file, and reaches only the docker client environment', async () => {
    const w = world();
    const r = await coolifyActions.backup_db(w.ctx);
    const said = everythingSaid(w, [r]);
    for (const secret of [URL_VALUE, PASSWORD, 'db.example.test:5432/stg_hrm?sslmode']) expect(said).not.toContain(secret);
    expect(filesIn(w.dir)).not.toContain(PASSWORD);
    expect(w.envs.some((e) => e.DATABASE_URL === URL_VALUE)).toBe(true);
    expect(w.envs.filter((e) => e.DATABASE_URL).length).toBe(2);
  });

  it('a failure that echoes the URL is scrubbed, and no dump file is kept', async () => {
    const w = world({ dumpFails: `pg_dump: error: connection to server at "db.example.test" failed for ${URL_VALUE} password ${PASSWORD}` });
    const err = await coolifyActions.backup_db(w.ctx).then(() => null, (e) => e);
    expect(err.message).toMatch(/AGENT_BACKUP_DUMP_FAILED/);
    expect(err.message).not.toContain(PASSWORD);
    expect(err.message).not.toContain(URL_VALUE);
    expect(readdirSync(w.dir)).toEqual([]);
  });

  it('an unreadable server version scrubs what the client said', async () => {
    const w = world();
    const run = w.ctx.run;
    w.ctx.run = async (file, args, opts) => (args.some((a) => a.includes('server_version_num')) ? { code: 2, stdout: '', stderr: `psql: ${URL_VALUE} could not connect` } : run(file, args, opts));
    const err = await coolifyActions.backup_db(w.ctx).then(() => null, (e) => e);
    expect(err.message).toMatch(/AGENT_BACKUP_SERVER_UNREADABLE/);
    expect(err.message).not.toContain(PASSWORD);
  });
});

describe('backupNetwork is validated when the agent starts', () => {
  const base = (backupNetwork) => ({
    coreUrl: 'https://core.test',
    projects: [{ id: '00000000-0000-0000-0000-000000000001', tokenEnv: 'T', servers: { stg: { kind: 'coolify', environment: 'stg', targets: [MINE], url: 'https://c.test', tokenEnv: 'CT', shell: {}, backupDir: '/tmp/x', backupNetwork } } }],
  });
  const load = (b) => parseConfig(b);

  it('takes digest-pinned images and refuses a bare tag, a missing endpoint and no images', () => {
    expect(load(base({ dockerHost: 'unix:///run/dump.sock', images: { 16: DIGEST(16) } })).projects[0].servers.stg.backupNetwork.images['16']).toBe(DIGEST(16));
    expect(() => load(base({ dockerHost: 'unix:///run/dump.sock', images: { 16: 'postgres:16-alpine' } }))).toThrow(/pinned by digest/);
    expect(() => load(base({ images: { 16: DIGEST(16) } }))).toThrow(/dockerHost/);
    expect(() => load(base({ dockerHost: 'unix:///run/dump.sock', images: {} }))).toThrow(/pinned by digest/);
  });
});
