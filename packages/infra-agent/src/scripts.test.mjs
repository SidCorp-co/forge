// @direct-test-of packages/infra-agent/src/scripts.mjs
// @direct-test-of packages/infra-agent/src/docker.mjs
// @direct-test-of packages/infra-agent/src/host.mjs
// @direct-test-of packages/infra-agent/src/config.mjs
// ISS-1960 (REQ-126 BC-10): the host-script deploy and the named reads the tool Forge replaces carries.
// The argv is the operator's, in this agent's config; an order names it and may add only a version.

import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.mjs';
import { dockerActions } from './docker.mjs';
import { hostActions } from './host.mjs';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const SCRIPTS = {
  'epod-deploy': { argv: ['/opt/deploy/deploy.sh', '{version}'], versioned: true },
  'epod-restart-all': { argv: ['/opt/deploy/restart.sh'] },
};
const READS = { 'migrate-status': { argv: ['/srv/webauto/crm-migrate', 'status'] } };
const server = (over = {}) => ({ name: 'epod', kind: 'docker', environment: 'prod', targets: ['epod-api'], scripts: SCRIPTS, reads: READS, ...over });
const ctxOf = (params, over, seen, out = { code: 0, stdout: 'ok\n', stderr: '' }) => ({
  server: server(over),
  env: {},
  params,
  run: async (file, args) => {
    seen.push([file, ...args]);
    return out;
  },
  now: () => new Date(),
});
const refusedWith = async (fn) => {
  try {
    await fn();
  } catch (e) {
    return e.code;
  }
  return null;
};

describe('a deploy by the operator script', () => {
  it('runs the listed argv with the version filled, on a docker and on a host machine', async () => {
    const seen = [];
    const r = await dockerActions.deploy(ctxOf({ script: 'epod-deploy', version: 'v1.4.2' }, {}, seen));
    expect(r.ok).toBe(true);
    expect(seen).toEqual([['/opt/deploy/deploy.sh', 'v1.4.2']]);
    const hostSeen = [];
    const h = await hostActions.deploy({ ...ctxOf({ script: 'epod-restart-all' }, { kind: 'host', exec: { mode: 'local' } }, hostSeen) });
    expect(h.ok).toBe(true);
    expect(hostSeen).toEqual([['/opt/deploy/restart.sh']]);
  });

  it('reports a failing script as AGENT_SCRIPT_FAILED with its exit code', async () => {
    const r = await dockerActions.deploy(ctxOf({ script: 'epod-restart-all' }, {}, [], { code: 3, stdout: '', stderr: 'boom' }));
    expect(r.ok).toBe(false);
    expect(r.result).toContain('AGENT_SCRIPT_FAILED');
    expect(r.result).toContain('exited 3');
  });

  it('refuses by name a script it does not list, a missing or surplus version, and a bad version', async () => {
    const at = (params) => refusedWith(() => dockerActions.deploy(ctxOf(params, {}, [])));
    expect(await at({ script: 'rm-rf' })).toBe('AGENT_COMMAND_NOT_HELD');
    expect(await at({ script: 'epod-deploy' })).toBe('AGENT_PARAM_INVALID');
    expect(await at({ script: 'epod-restart-all', version: 'v1' })).toBe('AGENT_PARAM_INVALID');
    expect(await at({ script: 'epod-deploy', version: 'latest' })).toBe('AGENT_PARAM_INVALID');
    expect(await at({ script: 'epod-deploy', version: '$(id)' })).toBe('AGENT_PARAM_INVALID');
    expect(await at({ script: 'epod-restart-all', argv: ['x'] })).toBe('AGENT_PARAM_UNKNOWN');
  });

  it('refuses a host deploy that names no script, and a machine that lists none', async () => {
    expect(await refusedWith(() => hostActions.deploy(ctxOf({}, { kind: 'host', exec: { mode: 'local' } }, [])))).toBe('AGENT_PARAM_INVALID');
    expect(await refusedWith(() => dockerActions.deploy(ctxOf({ script: 'epod-deploy', version: 'v1' }, { scripts: undefined }, [])))).toBe('AGENT_COMMAND_NOT_HELD');
  });
});

describe('a named read', () => {
  it('runs the listed argv and returns what it printed', async () => {
    const seen = [];
    const r = await dockerActions.read(ctxOf({ name: 'migrate-status' }, {}, seen, { code: 0, stdout: 'up to date\n', stderr: '' }));
    expect(seen).toEqual([['/srv/webauto/crm-migrate', 'status']]);
    expect(r).toEqual({ ok: true, result: 'up to date' });
  });

  it('refuses a name it does not list and a param it does not take', async () => {
    expect(await refusedWith(() => dockerActions.read(ctxOf({ name: 'shell' }, {}, [])))).toBe('AGENT_COMMAND_NOT_HELD');
    expect(await refusedWith(() => dockerActions.read(ctxOf({ name: 'migrate-status', argv: ['x'] }, {}, [])))).toBe('AGENT_PARAM_UNKNOWN');
  });

  it('answers a non-zero exit as a failed read naming the code', async () => {
    const r = await hostActions.read(ctxOf({ name: 'migrate-status' }, { kind: 'host', exec: { mode: 'local' } }, [], { code: 2, stdout: '', stderr: 'bad' }));
    expect(r.ok).toBe(false);
    expect(r.result).toContain('AGENT_READ_FAILED');
  });
});

describe('the config that lists them', () => {
  const cfg = (machine) => ({
    coreUrl: 'https://core.example',
    projects: [{ id: PROJECT, tokenEnv: 'T', servers: { epod: { kind: 'docker', environment: 'prod', targets: ['epod-api'], ...machine } } }],
  });
  it('takes scripts and reads on a docker machine and per service', () => {
    const c = parseConfig(cfg({ scripts: SCRIPTS, reads: READS, services: { epodsystem: { targets: ['epod-api'], reads: READS } } }));
    expect(Object.keys(c.projects[0].servers.epod.scripts)).toEqual(['epod-deploy', 'epod-restart-all']);
  });
  it.each([
    ['a relative file', { scripts: { x: { argv: ['deploy.sh'] } } }, '.scripts.x.argv'],
    ['a placeholder that is not the whole version word', { scripts: { x: { argv: ['/a', 'v{version}'], versioned: true } } }, 'placeholder'],
    ['{version} on a command not declared versioned', { scripts: { x: { argv: ['/a', '{version}'] } } }, 'versioned'],
    ['a stray key', { reads: { x: { argv: ['/a'], shell: true } } }, 'takes "argv" only'],
    ['an empty table', { reads: {} }, '.reads'],
  ])('refuses %s by name', (_n, machine, want) => {
    expect(() => parseConfig(cfg(machine))).toThrow(want);
  });
  it.each([
    ['docker --format', ['/usr/bin/docker', 'inspect', '--format', '{{.State.Health.Status}}', 'epod-api']],
    ['varnishncsa -F', ['/usr/bin/varnishncsa', '-F', '%{Varnish:hitmiss}x']],
  ])('takes a brace in a read argv as literal text: %s', (_n, argv) => {
    const c = parseConfig(cfg({ reads: { probe: { argv } } }));
    expect(c.projects[0].servers.epod.reads.probe.argv).toEqual(argv);
  });
  it('refuses {version} in a read, which never fills it', () => {
    expect(() => parseConfig(cfg({ reads: { x: { argv: ['/a', '{version}'] } } }))).toThrow('a read takes no {version}');
  });
  it('still holds a script to the placeholder rule', () => {
    expect(() => parseConfig(cfg({ scripts: { x: { argv: ['/a', '{{.State}}'], versioned: true } } }))).toThrow('placeholder');
  });
  it('refuses scripts on a k8s machine', () => {
    const raw = cfg({});
    raw.projects[0].servers.epod = { kind: 'k8s', environment: 'dev', namespace: 'a', kubeconfig: '/k', targets: ['deployment/a'], scripts: SCRIPTS };
    expect(() => parseConfig(raw)).toThrow('only a docker or host machine');
  });
});
