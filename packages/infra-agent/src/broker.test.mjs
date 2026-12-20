// @direct-test-of packages/infra-agent/src/broker.mjs
// @direct-test-of packages/infra-agent/src/access.mjs
// @direct-test-of packages/infra-agent/bin/forge-infra-agent.mjs
// @direct-test-of packages/infra-agent/src/config.mjs

import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAgent } from './agent.mjs';
import { parseConfig } from './config.mjs';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const GRANT = '33333333-3333-4333-8333-333333333333';
const TEAM_TOKEN = 'coolify-team-token-value';
const UUID_A = 'aaaaaaaaaaaa1111';
const UUID_B = 'bbbbbbbbbbbb2222';

const grant = (over = {}) => ({
  id: GRANT,
  server: 'cool',
  environment: 'prod',
  kind: 'app_token',
  scope: { apps: ['app-a'], operations: ['deploy', 'logs'] },
  expiresAt: '2030-01-01T00:00:00.000Z',
  ...over,
});

/** One docker log frame: stream 1 is stdout, 2 is stderr. */
const frame = (stream, text) => {
  const body = Buffer.from(text);
  const head = Buffer.alloc(8);
  head[0] = stream;
  head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body]);
};

function setup(_unused = true, { shell, containers } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'broker-'));
  const socket = join(dir, 'docker.sock');
  if (shell === undefined) shell = { dockerHost: `unix://${socket}` };
  const servers = [];
  const dockerRequests = [];
  const config = parseConfig({
    coreUrl: 'https://core.test',
    projects: [
      {
        id: PROJECT,
        tokenEnv: 'T',
        servers: {
          cool: {
            kind: 'coolify',
            environment: 'prod',
            url: 'https://coolify.test',
            tokenEnv: 'COOLIFY_TOKEN',
            targets: [UUID_A, UUID_B],
            ...(shell ? { shell } : {}),
            services: { 'app-a': { targets: [UUID_A] }, 'app-b': { targets: [UUID_B] } },
            brokerDir: join(dir, 'broker'),
          },
        },
      },
    ],
  });
  const coolifyCalls = [];
  const bodies = [];
  const commandReports = [];
  const commandFetches = [];
  let pending = null;
  let current = grant();
  let refuseOkReport = false;
  const env = { T: 'tok', COOLIFY_TOKEN: TEAM_TOKEN };
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'coolify.test') {
      coolifyCalls.push(`${init.method ?? 'GET'} ${u.pathname}${u.search}`);
      if (u.pathname.endsWith('/deploy') && init.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      expect(init.headers.authorization).toBe(`Bearer ${TEAM_TOKEN}`);
      return new Response(JSON.stringify(u.pathname.endsWith('/logs') ? { logs: 'line one' } : { deployments: [{ ok: true }] }), { status: 200 });
    }
    const path = u.pathname.split('/servers/access-grants')[1] ?? '';
    if (u.pathname.includes('/servers/commands')) {
      if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ commands: pending ? [pending] : [] }), { status: 200 });
      if (u.pathname.endsWith('/claim')) return new Response(JSON.stringify({ ok: true, command: pending, signature: 'ab'.repeat(32), machine: null }), { status: 200 });
      if (u.pathname.endsWith('/report')) {
        commandReports.push(JSON.parse(init.body));
        pending = null;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
    }
    if (!u.pathname.includes('/servers/access-grants')) return new Response(JSON.stringify({ commands: [], lines: [] }), { status: 200 });
    if ((init.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify({ grants: u.search === '?state=approved' ? [current] : u.search === '?drop=pending' ? (current.ended ? [current] : []) : [] }), { status: 200 });
    }
    if (init.body) bodies.push(JSON.parse(init.body));
    if (path.endsWith('/claim')) return new Response(JSON.stringify({ ok: true, grant: current, signature: 'cd'.repeat(32) }), { status: 200 });
    if (path.endsWith('/report') && refuseOkReport && init.body && JSON.parse(init.body).ok) {
      return new Response(JSON.stringify({ code: 'SERVER_COMMAND_PARAM_SECRET', path: '/result' }), { status: 422 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const dockerCalls = [];
  const names = containers ?? { [UUID_A]: [`${UUID_A}-20261216T161342`], [UUID_B]: [`${UUID_B}-20261216T161343`] };
  const run = async (file, args, opts) => {
    dockerCalls.push([file, args, opts?.env?.DOCKER_HOST]);
    if (args[0] === 'ps') {
      const uuid = args[2].replace('name=', '');
      return { code: 0, stdout: (names[uuid] ?? []).map((n) => `${n}\t`).join('\n'), stderr: '' };
    }
    if (args[0] === 'inspect') return { code: 0, stdout: `sha256:${'b'.repeat(64)}\n`, stderr: '' };
    return { code: 1, stdout: '', stderr: `the docker CLI must not be used for ${args[0]}` };
  };
  /** Starts the fake docker endpoint (a read-only proxy: container names only) on the machine's socket, or `listen` for tcp. */
  const docker = async (answer, listen = socket) => {
    const server = createServer((req, res) => {
      dockerRequests.push(`${req.method} ${req.url}`);
      const out = answer ? answer(req) : { status: 200, body: Buffer.concat([frame(1, 'line one\n'), frame(2, 'password=hunter2hunter2\n')]) };
      res.writeHead(out.status, { 'content-type': 'application/vnd.docker.raw-stream' });
      res.end(out.body);
    });
    await new Promise((ok) => server.listen(listen, ok));
    servers.push(server);
    return server;
  };
  const agent = createAgent(config, { env, fetch, run, now: () => new Date('2026-12-18T00:00:00Z') });
  /** One relayed call as core queues it: the agent lists, claims, runs and reports it; the reply is what it reported. */
  const broker = async (method, url, handle, over = {}, cmd = {}) => {
    const m = /^\/v1\/apps\/([^/]+)\/([^/?]+)(?:\?tail=(.*))?$/.exec(url);
    const [, app, verb, tail] = m;
    const params = { grantId: GRANT, handle, app, ...(tail === undefined ? {} : { tail: Number.isNaN(Number(tail)) ? tail : Number(tail) }), ...over };
    pending = { id: randomUUID(), projectId: PROJECT, action: `broker_${verb}`, server: 'cool', service: app, environment: 'prod', mode: 'approved', params, ...cmd };
    commandFetches.push(pending.id);
    commandReports.length = 0;
    await agent.tick();
    const report = commandReports[0];
    if (!report) return { status: 0, body: { code: 'NOT_REPORTED' } };
    if (report.ok) return { status: 200, body: { ok: true, result: report.result } };
    const [, code, detail] = /^([A-Z_]+): (.*)$/s.exec(report.result) ?? [];
    return { status: 400, body: { code, detail, report } };
  };
  return {
    dir,
    agent,
    broker,
    bodies,
    coolifyCalls,
    dockerCalls,
    dockerRequests,
    docker,
    refuseOkReport: () => {
      refuseOkReport = true;
    },
    setGrant: (g) => {
      current = g;
    },
    /** Mints the grant: the report carries its handle, which core names in each relayed call. */
    async mint() {
      await agent.tick();
      const report = bodies.find((b) => b.ok !== undefined && 'signature' in b);
      return { report, token: report.handle };
    },
    commandReports,
    dir2: () => dir,
    cleanup: () => {
      for (const server of servers) server.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('an app_token on a Coolify machine is a broker credential (BC-28)', () => {
  it('mints a token that deploys and reads logs of its named app, and never reveals the team token', async () => {
    const t = setup();
    try {
      const { report, token } = await t.mint();
      expect(report.ok).toBe(true);
      expect(report.handoffPath).toBeUndefined();
      expect(readdirSync(join(t.dir, 'broker'))).toEqual([`${token}.json`]);
      expect(existsSync(join(t.dir, 'handoff'))).toBe(false);
      expect(report.handle).toMatch(/^forge_at_[a-f0-9]{16}$/);
      expect(JSON.stringify(report)).not.toContain(TEAM_TOKEN);
      expect(readFileSync(join(t.dir, 'broker', `${token}.json`), 'utf8')).not.toContain(TEAM_TOKEN);
      const deployed = await t.broker('POST', '/v1/apps/app-a/deploy', token);
      expect(deployed.status).toBe(200);
      // BC-7: a broker deploy keeps the image before and after, the whole id, on the history row
      const reported = t.commandReports[0];
      expect(reported.before).toMatchObject({ imageId: `sha256:${'b'.repeat(64)}` });
      expect(reported.after).toMatchObject({ imageId: `sha256:${'b'.repeat(64)}` });
      await t.docker();
      const logs = await t.broker('GET', '/v1/apps/app-a/logs?tail=5', token);
      expect(logs.status).toBe(200);
      expect(logs.body.result).toContain('line one');
      expect(logs.body.result).not.toContain('hunter2');
      expect(t.coolifyCalls).toEqual([`GET /api/v1/applications/${UUID_A}`, `POST /api/v1/deploy?uuid=${UUID_A}&force=false`, `GET /api/v1/applications/${UUID_A}`]);
      expect(t.dockerRequests).toEqual([`GET /containers/${UUID_A}-20261216T161342/logs?stdout=1&stderr=1&tail=5`]);
    } finally {
      t.cleanup();
    }
  });

  it('reports prose a credential scanner reads as clean: no token-looking handle, no token pair, no path', async () => {
    const t = setup();
    try {
      const { report } = await t.mint();
      expect(report.result).not.toMatch(/forge_at_/);
      expect(report.result).not.toMatch(/token\s+\S/i);
      expect(report.result).toContain('app-a');
      expect(report.handle).toMatch(/^forge_at_[a-f0-9]{16}$/);
    } finally {
      t.cleanup();
    }
  });

  it('drops the record and ends the grant failed when core refuses the report', async () => {
    const t = setup();
    try {
      t.refuseOkReport();
      await t.agent.tick();
      const [refused, failed] = t.bodies.filter((b) => 'signature' in b);
      expect(refused.ok).toBe(true);
      expect(failed.ok).toBe(false);
      expect(failed.handle).toBeUndefined();
      expect(failed.result).toContain('SERVER_COMMAND_PARAM_SECRET');
      expect(failed.result).toContain('dropped');
      expect(existsSync(join(t.dir, 'broker', `${refused.handle}.json`))).toBe(false);
    } finally {
      t.cleanup();
    }
  });

  it('refuses the same token on another app by name, and calls Coolify for nothing', async () => {
    const t = setup();
    try {
      const { token } = await t.mint();
      const out = await t.broker('POST', '/v1/apps/app-b/deploy', token);
      expect(out.body.code).toBe('AGENT_BROKER_APP_DENIED');
      expect(t.coolifyCalls).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  it('has no executor for any other verb: a set_env or restart relayed to it is refused by name', async () => {
    const t = setup();
    try {
      const { token } = await t.mint();
      for (const verb of ['set_env', 'restart', 'exec']) {
        const out = await t.broker('POST', `/v1/apps/app-a/${verb}`, token);
        expect(out.body.code).toBe('AGENT_ACTION_UNSUPPORTED');
      }
      expect(t.coolifyCalls).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  it('honours only the operations the grant names', async () => {
    const t = setup();
    try {
      t.setGrant(grant({ scope: { apps: ['app-a'], operations: ['logs'] } }));
      const { token } = await t.mint();
      expect((await t.broker('POST', '/v1/apps/app-a/deploy', token)).body.code).toBe('AGENT_BROKER_OPERATION_DENIED');
      await t.docker();
      expect((await t.broker('GET', '/v1/apps/app-a/logs', token)).status).toBe(200);
    } finally {
      t.cleanup();
    }
  });

  it('refuses after revoke, dropping the record, and reports no value', async () => {
    const t = setup();
    try {
      const { report, token } = await t.mint();
      t.setGrant(grant({ ended: true, handle: report.handle }));
      t.bodies.length = 0;
      await t.agent.tick();
      expect(existsSync(join(t.dir, 'broker', `${token}.json`))).toBe(false);
      const out = await t.broker('GET', '/v1/apps/app-a/logs', token);
      expect(out.body.code).toBe('AGENT_BROKER_GRANT_REVOKED');
      expect(t.coolifyCalls).toEqual([]);
      const dropped = t.bodies.find((b) => 'ok' in b && !('signature' in b));
      expect(dropped.ok).toBe(true);
    } finally {
      t.cleanup();
    }
  });

  it('refuses a handle this agent never minted and a grant past its end, whatever core queued', async () => {
    const t = setup();
    try {
      await t.mint();
      expect((await t.broker('GET', '/v1/apps/app-a/logs', 'forge_at_0000000000000000')).body.code).toBe('AGENT_BROKER_GRANT_REVOKED');
      expect((await t.broker('GET', '/v1/apps/app-a/logs', 'not-a-handle')).body.code).toBe('AGENT_BROKER_GRANT_UNKNOWN');
      const late = setup();
      try {
        late.setGrant(grant({ expiresAt: '2026-12-17T00:00:00.000Z' }));
        const l = await late.mint();
        expect((await late.broker('GET', '/v1/apps/app-a/logs', l.token)).body.code).toBe('AGENT_BROKER_GRANT_EXPIRED');
        expect((await late.broker('POST', '/v1/apps/app-a/deploy', l.token)).body.code).toBe('AGENT_BROKER_GRANT_EXPIRED');
        expect(late.coolifyCalls).toEqual([]);
      } finally {
        late.cleanup();
      }
    } finally {
      t.cleanup();
    }
  });

  it('refuses a call queued for another project than the record was issued for', async () => {
    const t = setup();
    try {
      const { token } = await t.mint();
      const out = await t.broker('POST', '/v1/apps/app-a/deploy', token, {}, { projectId: '99999999-9999-4999-8999-999999999999' });
      expect(out.body.code).toBe('AGENT_BROKER_GRANT_UNKNOWN');
      expect(t.coolifyCalls).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  it('refuses to mint for an app the host did not list', async () => {
    const t = setup();
    try {
      t.setGrant(grant({ scope: { apps: ['app-z'], operations: ['deploy'] } }));
      await t.agent.tick();
      const report = t.bodies.find((b) => 'signature' in b);
      expect(report.ok).toBe(false);
      expect(report.result).toContain('AGENT_ACCESS_SCOPE_DENIED');
    } finally {
      t.cleanup();
    }
  });
});

describe('broker logs come from the declared app containers, never the Coolify logs API', () => {
  const mintLogs = async (t) => (await t.mint()).token;

  it('reads only the grant app containers, with the default tail', async () => {
    const t = setup();
    try {
      const token = await mintLogs(t);
      await t.docker();
      const out = await t.broker('GET', '/v1/apps/app-a/logs', token);
      expect(out.status).toBe(200);
      expect(t.dockerCalls.filter((c) => c[1][0] === 'logs')).toEqual([]);
      expect(t.dockerRequests).toEqual([`GET /containers/${UUID_A}-20261216T161342/logs?stdout=1&stderr=1&tail=100`]);
      expect(t.coolifyCalls).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  it('asks the container by NAME, demultiplexes docker frames, scrubs, and reads a tcp endpoint', async () => {
    const probe = createServer();
    await new Promise((ok) => probe.listen(0, '127.0.0.1', ok));
    const { port } = probe.address();
    await new Promise((ok) => probe.close(ok));
    const t = setup(true, { shell: { dockerHost: `tcp://127.0.0.1:${port}` } });
    try {
      const token = await mintLogs(t);
      await t.docker(undefined, { host: '127.0.0.1', port });
      const out = await t.broker('GET', '/v1/apps/app-a/logs', token);
      expect(out.status).toBe(200);
      expect(out.body.result).toBe('line one\npassword=[filtered]');
      expect(t.dockerRequests[0]).toMatch(/^GET \/containers\/aaaaaaaaaaaa1111-20261216T161342\/logs\?/);
    } finally {
      t.cleanup();
    }
  });

  it('serves the raw text of a TTY container, which docker sends unframed', async () => {
    const t = setup();
    try {
      const token = await mintLogs(t);
      await t.docker(() => ({ status: 200, body: Buffer.from('plain tty line\nsecond\n') }));
      const out = await t.broker('GET', '/v1/apps/app-a/logs', token);
      expect(out.body.result).toBe('plain tty line\nsecond');
    } finally {
      t.cleanup();
    }
  });

  it('refuses a non-200 from the docker endpoint AGENT_TARGET_UNREADABLE, with no CLI fallback', async () => {
    const t = setup();
    try {
      const token = await mintLogs(t);
      await t.docker(() => ({ status: 403, body: Buffer.from('proxy: forbidden') }));
      const out = await t.broker('GET', '/v1/apps/app-a/logs', token);
      expect(out.body.code).toBe('AGENT_TARGET_UNREADABLE');
      expect(out.body.detail).toContain('403');
      expect(t.dockerCalls.some((c) => c[1][0] === 'logs')).toBe(false);
      expect(t.coolifyCalls).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  it('refuses an app with no containers by name, with no fallback', async () => {
    const t = setup(true, { containers: { [UUID_A]: [], [UUID_B]: [] } });
    try {
      const token = await mintLogs(t);
      const out = await t.broker('GET', '/v1/apps/app-a/logs', token);
      expect(out.body.code).toBe('AGENT_BROKER_APP_CONTAINERS_UNKNOWN');
      expect(t.dockerCalls.some((c) => c[1][0] === 'logs')).toBe(false);
      expect(t.coolifyCalls).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  it('does not read a container whose name only contains the uuid', async () => {
    const t = setup(true, { containers: { [UUID_A]: [`sidecar-${UUID_A}`, `x${UUID_A}`], [UUID_B]: [] } });
    try {
      const token = await mintLogs(t);
      expect((await t.broker('GET', '/v1/apps/app-a/logs', token)).body.code).toBe('AGENT_BROKER_APP_CONTAINERS_UNKNOWN');
      expect(t.dockerCalls.some((c) => c[1][0] === 'logs')).toBe(false);
    } finally {
      t.cleanup();
    }
  });

  it('refuses by name on a machine that declares no shell, and never calls Coolify logs', async () => {
    const t = setup(true, { shell: null });
    try {
      const token = await mintLogs(t);
      const out = await t.broker('GET', '/v1/apps/app-a/logs', token);
      expect(out.body.code).toBe('AGENT_BROKER_APP_CONTAINERS_UNKNOWN');
      expect(out.body.detail).toContain('shell');
      expect(t.coolifyCalls).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  it('keeps APP_DENIED for an app outside the grant, reading no container of it', async () => {
    const t = setup();
    try {
      const token = await mintLogs(t);
      expect((await t.broker('GET', '/v1/apps/app-b/logs', token)).body.code).toBe('AGENT_BROKER_APP_DENIED');
      expect(t.dockerCalls.some((c) => c[1][0] === 'logs')).toBe(false);
    } finally {
      t.cleanup();
    }
  });

  it('refuses a tail outside 1..500 by name', async () => {
    const t = setup();
    try {
      const token = await mintLogs(t);
      for (const bad of ['0', '501', 'x', '1.5']) {
        const out = await t.broker('GET', `/v1/apps/app-a/logs?tail=${bad}`, token);
        expect(out.body.code).toBe('AGENT_BROKER_TAIL_INVALID');
      }
      expect(t.dockerCalls.some((c) => c[1][0] === 'logs')).toBe(false);
    } finally {
      t.cleanup();
    }
  });
});

describe('the loopback listener and handoff file are gone', () => {
  it('refuses a config that still carries the broker key, by name', () => {
    const base = { coreUrl: 'https://core.test', projects: [{ id: PROJECT, tokenEnv: 'T', servers: { cool: { kind: 'coolify', environment: 'prod', url: 'https://coolify.test', tokenEnv: 'C', targets: [UUID_A] } } }] };
    expect(() => parseConfig(base)).not.toThrow();
    expect(() => parseConfig({ ...base, broker: { listen: '127.0.0.1:8787', url: 'https://b.test' } })).toThrow(/\.broker.*removed/);
  });
});
