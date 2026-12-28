// @direct-test-of packages/infra-agent/src/compose-service.mjs
// @direct-test-of packages/infra-agent/src/handed-values.mjs
// @direct-test-of packages/infra-agent/src/docker.mjs
// REQ-152 BC-8: a new compose service whose config files are filled from the values core handed at claim.

import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAgent } from './agent.mjs';
import { parseConfig } from './config.mjs';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const REF = 'secret://epod/monitoring-token';
const HANDED = 'handedvalue-9Xq2k7Lm';
const ORDER = {
  name: 'host-agent',
  image: 'grafana/alloy:v1.5.0',
  ports: ['12345:12345'],
  volumes: ['/var/log:/host/log:ro'],
  files: [{ path: 'config.alloy', mount: '/etc/alloy/config.alloy', content: `remote "prom" {\n  token = "${REF}"\n}\n` }],
};

const ID = '22222222-2222-4222-8222-222222222222';
const order = (action, params, extra = {}) => ({ id: ID, server: 'epod-host', environment: 'dev', action, params, ...extra });

function world({ values = { [REF]: HANDED }, upFails = false, upThrows = false, standing = '', rmFails = false, shared = false } = {}) {
  const envDir = mkdtempSync(join(tmpdir(), 'add-service-'));
  let command = order('add_service', ORDER, shared ? { service: 'epod-api' } : {});
  const reports = [];
  const log = [];
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path.includes('/servers/access-grants')) return new Response(JSON.stringify({ grants: [] }), { status: 200 });
    if (path.includes('/servers/session-lines')) return new Response(JSON.stringify({ lines: [] }), { status: 200 });
    if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ commands: [command] }), { status: 200 });
    if (path.endsWith('/claim')) return new Response(JSON.stringify({ ok: true, command, signature: 'ab'.repeat(32), values }), { status: 200 });
    reports.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  let containers = standing;
  const run = async (file, args) => {
    log.push([file, ...args]);
    if (args[0] === 'ps') return { code: 0, stdout: containers, stderr: '' };
    if (args.includes('up')) {
      if (upThrows) throw new Error('docker vanished mid-run');
      if (upFails) return { code: 1, stdout: '', stderr: 'pull access denied' };
      containers = 'epod-host-agent-1\n';
      return { code: 0, stdout: '', stderr: '' };
    }
    if (args.includes('rm')) {
      if (rmFails) return { code: 1, stdout: '', stderr: 'container busy' };
      containers = '';
      return { code: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'inspect' && args.includes('{{json .Config.Labels}}')) return { code: 0, stdout: JSON.stringify({ 'com.docker.compose.project': 'epod' }), stderr: '' };
    if (args[0] === 'inspect') return { code: 0, stdout: JSON.stringify([{ State: { Status: 'running', Running: true, StartedAt: 't1' }, Config: { Image: ORDER.image }, Image: 'sha256:aa' }]), stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const servers = { 'epod-host': { kind: 'docker', environment: 'dev', targets: ['epod-api'], scope: { composeProject: 'epod' }, envDir, ...(shared ? { services: { 'epod-api': { targets: ['epod-api'] } } } : {}) } };
  const config = parseConfig({ coreUrl: 'https://core.test', projects: [{ id: PROJECT, tokenEnv: 'T', servers }] });
  const tick = () => createAgent(config, { env: { T: 'tok-secret-value' }, fetch, run }).tick();
  const dir = join(envDir, 'services', 'epod-host-agent');
  const next = (action, params, extra) => {
    command = order(action, params, extra);
  };
  return { tick, reports, log, dir, next, envDir, servers };
}

describe('add_service writes the new service and its files on the machine, and reports names only', () => {
  it('fills each config file from the handed value, mounts it read-only, and brings the service up', async () => {
    const w = world();
    await w.tick();
    const file = join(w.dir, 'files', 'config.alloy');
    expect(readFileSync(file, 'utf8')).toContain(`token = "${HANDED}"`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const compose = JSON.parse(readFileSync(join(w.dir, 'compose.json'), 'utf8'));
    expect(compose.services['host-agent']).toMatchObject({
      image: 'grafana/alloy:v1.5.0',
      ports: ['12345:12345'],
      volumes: ['/var/log:/host/log:ro', `${file}:/etc/alloy/config.alloy:ro`],
    });
    expect(w.log.at(-1)).toEqual(['docker', 'compose', '-p', 'epod', '--project-directory', w.dir, '-f', join(w.dir, 'compose.json'), 'up', '-d', 'host-agent']);
    expect(w.reports[0]).toMatchObject({ ok: true, after: { service: 'host-agent', files: ['config.alloy'] } });
    expect(JSON.stringify(w.reports)).not.toContain(HANDED);
    expect(JSON.stringify(w.log)).not.toContain(HANDED);
  });

  it('a reference core did not hand writes nothing', async () => {
    const w = world({ values: { 'secret://epod/other': 'x-value-123456' } });
    await w.tick();
    expect(w.reports[0].ok).toBe(false);
    expect(w.reports[0].result).toContain('AGENT_PROJECT_VALUE_NOT_HANDED');
    expect(existsSync(w.dir)).toBe(false);
  });

  it('a service that already stands is never replaced', async () => {
    const w = world({ standing: 'epod-host-agent-1\n' });
    await w.tick();
    expect(w.reports[0].result).toContain('AGENT_SERVICE_EXISTS');
    expect(existsSync(w.dir)).toBe(false);
  });

  it('a service that does not come up leaves no file holding the value behind', async () => {
    const w = world({ upFails: true });
    await w.tick();
    expect(w.reports[0]).toMatchObject({ ok: false });
    expect(w.reports[0].result).toContain('the files written for it were removed');
    expect(existsSync(w.dir)).toBe(false);
  });
});

describe('the agent owns the service it added: later orders reach it, and remove takes it away (REQ-152 BC-8)', () => {
  const restart = ['restart', { target: 'epod-host-agent-1' }, { service: 'host-agent' }];

  for (const shared of [false, true]) {
    it(`a restart on the added service runs with no edit of the agent's config (${shared ? 'a machine listing its services' : 'one target list'})`, async () => {
      const w = world({ shared });
      await w.tick();
      expect(w.reports[0]).toMatchObject({ ok: true });
      expect(w.reports[0].result).toContain('epod-host-agent-1');
      w.next(...restart);
      await w.tick();
      expect(w.reports[1].result).not.toContain('AGENT_TARGET_NOT_ALLOWED');
      expect(w.reports[1].result).not.toContain('AGENT_SERVICE_NOT_HELD');
      expect(w.reports[1]).toMatchObject({ ok: true });
      expect(w.log).toContainEqual(['docker', 'restart', '--time', '10', 'epod-host-agent-1']);
      expect(w.servers['epod-host'].targets).toEqual(['epod-api']);
    });
  }

  it('remove stops and removes its container and the files it wrote, and a restart after it is refused', async () => {
    const w = world();
    await w.tick();
    w.next('remove_service', { name: 'host-agent' }, { service: 'host-agent' });
    await w.tick();
    expect(w.reports[1]).toMatchObject({ ok: true, after: { service: 'host-agent', removed: true } });
    expect(w.log).toContainEqual(['docker', 'compose', '-p', 'epod', '--project-directory', w.dir, '-f', join(w.dir, 'compose.json'), 'rm', '--stop', '--force', 'host-agent']);
    expect(existsSync(w.dir)).toBe(false);
    w.next(...restart);
    await w.tick();
    expect(w.reports[2].result).toContain('AGENT_TARGET_NOT_ALLOWED');
  });

  it('remove of a service this agent did not add runs nothing on the machine', async () => {
    const w = world();
    w.next('remove_service', { name: 'epod-api' }, { service: 'epod-api' });
    await w.tick();
    expect(w.reports[0].result).toContain('AGENT_SERVICE_NOT_ADDED');
    expect(w.log.filter((l) => l.includes('rm'))).toEqual([]);
  });

  it('a remove whose container will not go keeps the files and reports the failure, so it can be ordered again', async () => {
    const w = world({ rmFails: true });
    await w.tick();
    w.next('remove_service', { name: 'host-agent' }, { service: 'host-agent' });
    await w.tick();
    expect(w.reports[1]).toMatchObject({ ok: false });
    expect(w.reports[1].result).toContain('container busy');
    expect(existsSync(join(w.dir, 'compose.json'))).toBe(true);
  });

  it('a failed add removes any container it created and leaves no file, and the service is no target', async () => {
    const w = world({ upFails: true });
    await w.tick();
    expect(w.log).toContainEqual(['docker', 'compose', '-p', 'epod', '--project-directory', w.dir, '-f', join(w.dir, 'compose.json'), 'rm', '--stop', '--force', 'host-agent']);
    expect(existsSync(w.dir)).toBe(false);
    w.next(...restart);
    await w.tick();
    expect(w.reports[1].result).toContain('AGENT_TARGET_NOT_ALLOWED');
  });

  it('an add that breaks mid-run leaves no file behind', async () => {
    const w = world({ upThrows: true });
    await w.tick();
    expect(w.reports[0]).toMatchObject({ ok: false });
    expect(existsSync(w.dir)).toBe(false);
  });
});
