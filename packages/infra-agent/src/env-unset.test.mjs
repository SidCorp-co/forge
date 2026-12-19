// @direct-test-of packages/infra-agent/src/params.mjs
// @direct-test-of packages/infra-agent/src/k8s.mjs
// @direct-test-of packages/infra-agent/src/coolify.mjs
// @direct-test-of packages/infra-agent/src/docker.mjs
// set_env can unset a variable by name (ISS-1847): k8s and coolify natively, a compose service from the
// agent's own override file; a name nothing of the agent's holds is refused on docker and a reported no-op on coolify (ISS-1960); no value is printed.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coolifyActions } from './coolify.mjs';
import { dockerActions } from './docker.mjs';
import { k8sActions } from './k8s.mjs';

const WORKLOAD = JSON.stringify({ metadata: { generation: 1 }, spec: { replicas: 1, selector: { matchLabels: { a: 'b' } }, template: { spec: { containers: [{ name: 'api', image: 'x:1' }] } } }, status: { readyReplicas: 1 } });

function k8s(params) {
  const log = [];
  return {
    log,
    ctx: {
      server: { name: 'hub', kind: 'k8s', environment: 'dev', targets: ['deployment/api'], kubeconfig: '/k', namespace: 'n', stateDir: join(tmpdir(), 'forge-infra-env-unset-state') },
      mode: 'immediate',
      env: {},
      params: { target: 'deployment/api', ...params },
      run: async (file, args) => {
        log.push(args);
        return { code: 0, stdout: args.includes('pods') ? '{"items":[]}' : WORKLOAD, stderr: '' };
      },
    },
  };
}

describe('k8s set_env unsets with kubectl’s own NAME- form', () => {
  it('sends the unset names as NAME- beside a set, and prints no secret-named name', async () => {
    const { ctx, log } = k8s({ env: { A: '1' }, unset: ['OLD', 'DB_PASSWORD'] });
    const out = await k8sActions.set_env(ctx);
    const call = log.find((a) => a.includes('set') && a.includes('env'));
    expect(call.slice(call.indexOf('-c'))).toEqual(['-c', 'api', 'A=1', 'OLD-', 'DB_PASSWORD-']);
    expect(out.ok).toBe(true);
    expect(out.result).toContain('OLD');
    expect(out.result).not.toContain('DB_PASSWORD');
  });
  it('refuses neither, a name in both, a bad name and a repeat', async () => {
    await expect(k8sActions.set_env(k8s({}).ctx)).rejects.toThrow(/AGENT_PARAM_INVALID.*"env".*"unset"/);
    await expect(k8sActions.set_env(k8s({ env: { A: '1' }, unset: ['A'] }).ctx)).rejects.toThrow(/in both/);
    await expect(k8sActions.set_env(k8s({ unset: ['bad name'] }).ctx)).rejects.toThrow(/AGENT_PARAM_INVALID/);
    await expect(k8sActions.set_env(k8s({ unset: ['A', 'A'] }).ctx)).rejects.toThrow(/AGENT_PARAM_INVALID/);
  });
});

function coolify(params, held) {
  const calls = [];
  return {
    calls,
    ctx: {
      server: { name: 'sso', kind: 'coolify', environment: 'dev', targets: ['app1'], url: 'https://c.test', tokenEnv: 'CT' },
      mode: 'immediate',
      env: { CT: 'tok' },
      params: { target: 'app1', ...params },
      fetch: async (url, init) => {
        calls.push([init.method, url.replace('https://c.test/api/v1', '')]);
        return new Response(JSON.stringify(init.method === 'GET' ? held : { message: 'ok' }), { status: 200 });
      },
    },
  };
}

describe('coolify set_env unsets through the variable’s own uuid', () => {
  const held = [{ key: 'OLD', uuid: 'u-old' }, { key: 'KEEP', uuid: 'u-keep' }];
  it('deletes the held variable and reports the names left', async () => {
    const { ctx, calls } = coolify({ unset: ['OLD'] }, held);
    const out = await coolifyActions.set_env(ctx);
    expect(calls).toContainEqual(['DELETE', '/applications/app1/envs/u-old']);
    expect(out.after.names).toEqual(['KEEP']);
  });
  it('treats an unset of a name it does not hold as a reported no-op, deleting nothing', async () => {
    const { ctx, calls } = coolify({ unset: ['OLD', 'GHOST'] }, held);
    const out = await coolifyActions.set_env(ctx);
    expect(out.ok).toBe(true);
    expect(calls).toContainEqual(['DELETE', '/applications/app1/envs/u-old']);
    expect(calls.filter(([m]) => m === 'DELETE')).toHaveLength(1);
    expect(out.changes).toEqual({ OLD: 'unset', GHOST: 'absent' });
    expect(out.before.names).toEqual(['OLD', 'KEEP']);
    expect(out.after.names).toEqual(['KEEP']);
  });
  it('an unset of only an absent name is ok and writes nothing', async () => {
    const { ctx, calls } = coolify({ unset: ['GHOST'] }, held);
    const out = await coolifyActions.set_env(ctx);
    expect(out.ok).toBe(true);
    expect(out.changes).toEqual({ GHOST: 'absent' });
    expect(calls.every(([m]) => m === 'GET')).toBe(true);
  });
});

describe('coolify set_env creates a variable the application does not hold yet', () => {
  const held = [{ key: 'HELD', uuid: 'u-held' }];
  function stub(params, { patchStatus = 200 } = {}) {
    const calls = [];
    return {
      calls,
      ctx: {
        server: { name: 'sso', kind: 'coolify', environment: 'dev', targets: ['app1'], url: 'https://c.test', tokenEnv: 'CT' },
        mode: 'immediate',
        env: { CT: 'tok' },
        params: { target: 'app1', ...params },
        fetch: async (url, init) => {
          calls.push([init.method, url.replace('https://c.test/api/v1', ''), init.body]);
          if (init.method === 'GET') return new Response(JSON.stringify(held), { status: 200 });
          if (init.method === 'PATCH' && patchStatus !== 200) return new Response(JSON.stringify({ message: 'Environment variable not found.' }), { status: patchStatus });
          return new Response(JSON.stringify({ uuid: 'new' }), { status: 201 });
        },
      },
    };
  }
  it('POSTs a new key and PATCHes a held one, reporting created and updated', async () => {
    const { ctx, calls } = stub({ env: { NEWKEY: 'v-new', HELD: 'v-held' } });
    const out = await coolifyActions.set_env(ctx);
    expect(calls.filter(([m]) => m !== 'GET').map(([m, u, b]) => [m, u, JSON.parse(b).key])).toEqual([
      ['POST', '/applications/app1/envs', 'NEWKEY'],
      ['PATCH', '/applications/app1/envs', 'HELD'],
    ]);
    expect(out.ok).toBe(true);
    expect(out.changes).toEqual({ NEWKEY: 'created', HELD: 'updated' });
    expect(out.after.names).toEqual(['HELD', 'NEWKEY']);
    expect(JSON.stringify(out)).not.toMatch(/v-new|v-held/);
  });
  it('still surfaces a Coolify 404 on the PATCH of a held key as a named failure, without the value', async () => {
    const { ctx } = stub({ env: { HELD: 'v-held' } }, { patchStatus: 404 });
    const err = await coolifyActions.set_env(ctx).catch((e) => e);
    expect(err.message).toMatch(/AGENT_COMMAND_FAILED/);
    expect(err.message).toMatch(/404/);
    expect(err.message).not.toContain('v-held');
  });
});

describe('docker set_env unsets what the agent’s override file holds', () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'forge-infra-unset-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const LABELS = { 'com.docker.compose.project': 'epod', 'com.docker.compose.service': 'api', 'com.docker.compose.project.working_dir': '/srv/epod', 'com.docker.compose.project.config_files': '/srv/epod/compose.yml' };
  const inspectJson = JSON.stringify([{ State: { Status: 'running', Running: true, StartedAt: 't', Health: null }, RestartCount: 0, Image: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaa', Config: { Image: 'r/epod/api:v1.0.0' } }]);
  const ctxOf = (params) => ({
    server: { name: 'epod', kind: 'docker', environment: 'dev', targets: ['epod-api'], scope: { composeProject: 'epod' }, envDir: dir },
    mode: 'immediate',
    env: {},
    params: { target: 'epod-api', ...params },
    run: async (file, args) => {
      if (args[0] === 'inspect' && args.includes('--format')) return { code: 0, stdout: JSON.stringify(LABELS), stderr: '' };
      if (args[0] === 'inspect') return { code: 0, stdout: inspectJson, stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
    now: () => new Date(0),
  });
  const file = () => JSON.parse(readFileSync(join(dir, 'epod-api.override.json'), 'utf8'));

  it('removes a variable the agent set, keeps the others, and names no secret', async () => {
    await dockerActions.set_env(ctxOf({ env: { A: '1', B: '2', DB_PASSWORD: 'hunter2hunter2' } }));
    const out = await dockerActions.set_env(ctxOf({ unset: ['A', 'DB_PASSWORD'] }));
    expect(file().services.api.environment).toEqual({ B: '2' });
    expect(out.after.envNames).toEqual(['B']);
    expect(JSON.stringify(out)).not.toMatch(/hunter2|DB_PASSWORD/);
  });
  it('refuses a name the agent never set, leaving the file as it was', async () => {
    await dockerActions.set_env(ctxOf({ env: { A: '1' } }));
    await expect(dockerActions.set_env(ctxOf({ unset: ['A', 'FROM_COMPOSE'] }))).rejects.toThrow(/AGENT_ENV_NOT_HELD/);
    expect(file().services.api.environment).toEqual({ A: '1' });
  });
});
