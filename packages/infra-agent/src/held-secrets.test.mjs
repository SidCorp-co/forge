// @direct-test-of packages/infra-agent/src/held-secrets.mjs
// @direct-test-of packages/infra-agent/src/params.mjs
// @direct-test-of packages/infra-agent/src/config.mjs
// @direct-test-of packages/infra-agent/src/agent.mjs
// @direct-test-of packages/infra-agent/src/docker.mjs
// @direct-test-of packages/infra-agent/src/k8s.mjs
// @direct-test-of packages/infra-agent/src/coolify.mjs
// ISS-2321 c13: a set_env value secret://<name> is a secret this machine holds; the agent writes its value, never the reference.

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from './agent.mjs';
import { parseConfig } from './config.mjs';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const COMMAND = '22222222-2222-4222-8222-222222222222';
const HELD = 'machineheld-Qz81kV3w';
const REF = 'secret://hub-db-pw';
const LABELS = {
  'com.docker.compose.project': 'hub',
  'com.docker.compose.service': 'api',
  'com.docker.compose.project.working_dir': '/srv/hub',
  'com.docker.compose.project.config_files': '/srv/hub/compose.yml',
};
const INSPECT = JSON.stringify([{ State: { Status: 'running', Running: true, StartedAt: 't', Health: null }, RestartCount: 0, Image: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaa', Config: { Image: 'registry.test/hub/api:v1' } }]);
const WORKLOAD = JSON.stringify({ metadata: { generation: 1 }, spec: { replicas: 1, selector: { matchLabels: { a: 'b' } }, template: { spec: { containers: [{ name: 'api', image: 'x:1' }] } } }, status: { readyReplicas: 1 } });

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forge-infra-held-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const MACHINES = () => ({
  docker: { kind: 'docker', environment: 'dev', targets: ['hub-api'], scope: { composeProject: 'hub' }, envDir: dir, secrets: { 'hub-db-pw': 'HUB_DB_PW' } },
  k8s: { kind: 'k8s', environment: 'dev', targets: ['deployment/api'], kubeconfig: '/k', namespace: 'n', stateDir: dir, secrets: { 'hub-db-pw': 'HUB_DB_PW' } },
  coolify: { kind: 'coolify', environment: 'dev', targets: ['app1'], url: 'https://c.test', tokenEnv: 'CT', secrets: { 'hub-db-pw': 'HUB_DB_PW' } },
});
const TARGET = { docker: 'hub-api', k8s: 'deployment/api', coolify: 'app1' };

/** One pass of the agent over one set_env order on one machine kind: what it wrote, reported, logged and printed. */
async function order(kind, env, { hostEnv = { T: 'tok-core-value', CT: 'tok-coolify', HUB_DB_PW: HELD } } = {}) {
  const command = { id: COMMAND, server: 'm', environment: 'dev', action: 'set_env', params: { target: TARGET[kind], env } };
  const reports = [];
  const written = [];
  const lines = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    if (u.host === 'c.test') {
      if (method !== 'GET') written.push(JSON.parse(init.body));
      return new Response(JSON.stringify(method === 'GET' ? [] : { message: 'ok' }), { status: 200 });
    }
    if (u.pathname.includes('/servers/access-grants')) return new Response(JSON.stringify({ grants: [] }), { status: 200 });
    if (u.pathname.includes('/servers/session-lines')) return new Response(JSON.stringify({ lines: [] }), { status: 200 });
    if (method === 'GET') return new Response(JSON.stringify({ commands: [command] }), { status: 200 });
    if (u.pathname.endsWith('/claim')) return new Response(JSON.stringify({ ok: true, command, signature: 'ab'.repeat(32) }), { status: 200 });
    reports.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const run = async (file, args) => {
    if (kind === 'k8s') {
      if (args.includes('set') && args.includes('env')) written.push(args);
      return { code: 0, stdout: args.includes('pods') ? '{"items":[]}' : WORKLOAD, stderr: '' };
    }
    if (args[0] === 'inspect' && args.includes('--format')) return { code: 0, stdout: JSON.stringify(LABELS), stderr: '' };
    if (args[0] === 'inspect') return { code: 0, stdout: INSPECT, stderr: '' };
    if (args.includes('up')) written.push(args);
    return { code: 0, stdout: '', stderr: '' };
  };
  const config = parseConfig({ coreUrl: 'https://core.test', projects: [{ id: PROJECT, tokenEnv: 'T', servers: { m: MACHINES()[kind] } }] });
  const done = await createAgent(config, { env: hostEnv, fetch, run, log: (m) => lines.push(m) }).tick();
  const override = join(dir, 'hub-api.override.json');
  return { report: reports[0], written, said: JSON.stringify({ reports, lines, done }), file: existsSync(override) ? readFileSync(override, 'utf8') : null };
}

describe('a set_env naming secret://<name> writes the secret this machine holds (c13)', () => {
  it('docker: the override file carries the held value, never the reference, and nothing reported, logged or printed does', async () => {
    const { report, file, said } = await order('docker', { DB_PASSWORD: REF, WORKERS: '4' });
    expect(report.ok, report.result).toBe(true);
    expect(JSON.parse(file).services.api.environment).toEqual({ DB_PASSWORD: HELD, WORKERS: '4' });
    expect(file).not.toContain('secret://');
    expect(said).not.toContain(HELD);
  });

  it('k8s: kubectl set env is handed the held value, never the reference, and nothing reported, logged or printed carries it', async () => {
    const { report, written, said } = await order('k8s', { DB_PASSWORD: REF, WORKERS: '4' });
    expect(report.ok, report.result).toBe(true);
    expect(written).toHaveLength(1);
    expect(written[0]).toContain(`DB_PASSWORD=${HELD}`);
    expect(written[0].join(' ')).not.toContain('secret://');
    expect(said).not.toContain(HELD);
  });

  it('coolify: the application variable is created with the held value, never the reference, and nothing reported, logged or printed carries it', async () => {
    const { report, written, said } = await order('coolify', { DB_PASSWORD: REF, WORKERS: '4' });
    expect(report.ok, report.result).toBe(true);
    expect(written).toEqual([{ key: 'DB_PASSWORD', value: HELD }, { key: 'WORKERS', value: '4' }]);
    expect(said).not.toContain(HELD);
  });
});

describe('a reference the machine cannot resolve fails the order by name and writes nothing (c13)', () => {
  for (const kind of ['docker', 'k8s', 'coolify']) {
    it(`${kind}: a name the config maps to nothing, and a mapped variable left empty, are each AGENT_HELD_VALUE_UNRESOLVED naming the cause`, async () => {
      const unmapped = await order(kind, { DB_PASSWORD: 'secret://other-pw', WORKERS: '4' });
      expect(unmapped.report.ok).toBe(false);
      expect(unmapped.report.result).toMatch(/AGENT_HELD_VALUE_UNRESOLVED: the machine held "other-pw" \(m has no "secrets" entry/);
      expect(unmapped.written).toEqual([]);
      expect(unmapped.file).toBeNull();

      const empty = await order(kind, { DB_PASSWORD: REF }, { hostEnv: { T: 'tok-core-value', CT: 'tok-coolify' } });
      expect(empty.report.ok).toBe(false);
      expect(empty.report.result).toMatch(/AGENT_HELD_VALUE_UNRESOLVED: the machine held "hub-db-pw" \(its variable HUB_DB_PW is not set/);
      expect(empty.written).toEqual([]);
      expect(empty.file).toBeNull();
    });
  }

  it('a project secret core did not hand over is AGENT_PROJECT_VALUE_NOT_HANDED, never written as its reference', async () => {
    const out = await order('k8s', { DB_PASSWORD: 'secret://epod/db-password' });
    expect(out.report.ok).toBe(false);
    expect(out.report.result).toMatch(/AGENT_PROJECT_VALUE_NOT_HANDED: the project held "epod\/db-password" came with no value/);
    expect(out.written).toEqual([]);
  });
});

describe('the config maps a secret name to the variable of the env file that holds it', () => {
  const machine = (extra) => ({ coreUrl: 'https://core.test', projects: [{ id: PROJECT, tokenEnv: 'FORGE_INFRA_TOKEN_HUB', servers: { m: { kind: 'k8s', environment: 'dev', targets: ['deployment/api'], kubeconfig: '/k', namespace: 'n', ...extra } } }] });
  it('takes names and variable names, and refuses a value, a bad name, the agent’s own token and a host machine', () => {
    expect(parseConfig(machine({ secrets: { 'hub-db-pw': 'HUB_DB_PW', 'api.key_2': 'API_KEY_2' } })).projects[0].servers.m.secrets).toEqual({ 'hub-db-pw': 'HUB_DB_PW', 'api.key_2': 'API_KEY_2' });
    expect(() => parseConfig(machine({ secrets: { 'hub-db-pw': 'hunter2 value' } }))).toThrow(/secrets\.hub-db-pw.*NAME of an environment variable/);
    expect(() => parseConfig(machine({ secrets: { 'hub/db': 'HUB_DB' } }))).toThrow(/secrets.*secret:\/\/<name>/);
    expect(() => parseConfig(machine({ secrets: { core: 'FORGE_INFRA_TOKEN_HUB' } }))).toThrow(/secrets\.core.*agent's own token/);
    expect(() => parseConfig(machine({ secrets: [] }))).toThrow(/secrets/);
    const host = { coreUrl: 'https://core.test', projects: [{ id: PROJECT, tokenEnv: 'T', servers: { h: { kind: 'host', environment: 'dev', targets: ['systemd:a'], exec: { mode: 'local' }, secrets: { a: 'A' } } } }] };
    expect(() => parseConfig(host)).toThrow(/secrets.*no set_env/);
  });
});
