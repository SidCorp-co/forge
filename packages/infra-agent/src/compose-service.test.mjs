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

function world({ values = { [REF]: HANDED }, upFails = false, standing = '' } = {}) {
  const envDir = mkdtempSync(join(tmpdir(), 'add-service-'));
  const command = { id: '22222222-2222-4222-8222-222222222222', server: 'epod-host', environment: 'dev', action: 'add_service', params: ORDER };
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
  const run = async (file, args) => {
    log.push([file, ...args]);
    if (args[0] === 'ps') return { code: 0, stdout: standing, stderr: '' };
    if (args.includes('up')) return upFails ? { code: 1, stdout: '', stderr: 'pull access denied' } : { code: 0, stdout: '', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const config = parseConfig({
    coreUrl: 'https://core.test',
    projects: [{ id: PROJECT, tokenEnv: 'T', servers: { 'epod-host': { kind: 'docker', environment: 'dev', targets: ['epod-api'], scope: { composeProject: 'epod' }, envDir } } }],
  });
  const tick = () => createAgent(config, { env: { T: 'tok-secret-value' }, fetch, run }).tick();
  const dir = join(envDir, 'services', 'epod-host-agent');
  return { tick, reports, log, dir };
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
