// @direct-test-of packages/infra-agent/src/k8s.mjs
// @direct-test-of packages/infra-agent/src/coolify.mjs
// @direct-test-of packages/infra-agent/src/backup.mjs

import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { coolifyActions } from './coolify.mjs';
import { k8sActions } from './k8s.mjs';

const W = JSON.stringify({ metadata: { generation: 1 }, spec: { replicas: 1, selector: { matchLabels: { a: 'b' } }, template: { spec: { containers: [{ name: 'c', image: 'x:1' }] } } }, status: { readyReplicas: 1 } });

describe('an in_cluster k8s machine uses the pod service account, never a kubeconfig', () => {
  const server = { name: 'rke2', kind: 'k8s', mode: 'in_cluster', namespace: 'hub', targets: ['deployment/api'] };
  const make = (env) => {
    const log = [];
    const run = async (file, args, opts) => {
      log.push({ file, args, env: opts?.env });
      return { code: 0, stdout: args.includes('json') ? (args.includes('pods') ? '{"items":[]}' : W) : 'ok', stderr: '' };
    };
    return { log, ctx: { server, mode: 'immediate', env, params: { target: 'deployment/api' }, run } };
  };

  it('runs kubectl with only the namespace, the in-cluster variables and no ambient kubeconfig', async () => {
    const { ctx, log } = make({ KUBERNETES_SERVICE_HOST: '10.0.0.1', KUBERNETES_SERVICE_PORT: '443', KUBECONFIG: '/root/admin' });
    expect((await k8sActions.status(ctx)).ok).toBe(true);
    expect(log[0].args.slice(0, 2)).toEqual(['-n', 'hub']);
    expect(log.every((c) => !c.args.includes('--kubeconfig'))).toBe(true);
    expect(log[0].env).toMatchObject({ KUBERNETES_SERVICE_HOST: '10.0.0.1', KUBERNETES_SERVICE_PORT: '443', HOME: '/nonexistent-forge-infra' });
    expect(log[0].env.KUBECONFIG).toBeUndefined();
  });

  it('refuses by name outside a pod and runs nothing (no fallback to a kubeconfig)', async () => {
    const { ctx, log } = make({});
    await expect(k8sActions.status(ctx)).rejects.toThrow(/AGENT_NOT_IN_CLUSTER/);
    await expect(Promise.resolve().then(() => k8sActions.backup_db({ ...ctx, params: { target: 'deployment/api', db: 'app' } }))).rejects.toThrow(/AGENT_NOT_IN_CLUSTER/);
    expect(log).toEqual([]);
  });
});

const MINE = 'mine1234abcd5678efgh9012';
const machine = (over = {}) => ({ name: 'sso', kind: 'coolify', environment: 'prod', targets: [MINE], url: 'https://coolify.test', tokenEnv: 'CT', shell: {}, backupDir: '/tmp/forge-infra-test-unused', ...over });

function coolify({ app = {}, images = '', running = `${MINE}-20261215T095954\t`, runningImage = 'sha256:aaa', params, server = machine(), apiFail, noDatabase = false } = {}) {
  const calls = { fetch: [], run: [] };
  return {
    calls,
    ctx: {
      server, params, mode: 'approved', env: { CT: 'tok' },
      fetch: async (url, init) => {
        calls.fetch.push([init.method, url.replace('https://coolify.test/api/v1', ''), init.body]);
        if (apiFail) return new Response('no', { status: 500 });
        // Coolify answers GET /deploy 405 since 2026-12-04: the deploy endpoint takes POST only
        if (url.includes('/deploy?') && init.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
        return new Response(JSON.stringify(init.method === 'GET' && url.includes('/applications/') ? { status: 'running', name: 'sso', git_commit_sha: 'old', ...app } : { message: 'ok' }), { status: 200 });
      },
      run: async (file, args) => {
        calls.run.push([file, ...args]);
        if (args[0] === 'ps') return { code: 0, stdout: noDatabase && args.includes('label=coolify.type=database') ? '' : running, stderr: '' };
        if (args[0] === 'inspect') return { code: 0, stdout: `${runningImage}\n`, stderr: '' };
        if (args[0] === 'images') return { code: 0, stdout: images, stderr: '' };
        return { code: 0, stdout: '', stderr: '' };
      },
      now: () => new Date(0),
    },
  };
}

describe('Coolify deploy is a POST', () => {
  it('queues the deployment with POST /deploy, the only verb Coolify accepts', async () => {
    const { ctx, calls } = coolify({ params: { target: MINE } });
    const r = await coolifyActions.deploy(ctx);
    expect(r.ok).toBe(true);
    expect(calls.fetch.map((c) => c[0])).toEqual(['GET', 'POST', 'GET']);
    expect(calls.fetch[1].slice(0, 2)).toEqual(['POST', `/deploy?uuid=${MINE}&force=false`]);
  });

  it('keeps the whole image id the container runs before and after (BC-7)', async () => {
    const { ctx } = coolify({ params: { target: MINE }, runningImage: `sha256:${'a'.repeat(64)}`, app: { docker_registry_image_name: 'reg/sso', docker_registry_image_tag: 'v1.2.3' } });
    const r = await coolifyActions.deploy(ctx);
    expect(r.before).toEqual({ image: 'reg/sso', tag: 'v1.2.3', imageId: `sha256:${'a'.repeat(64)}` });
    expect(r.after).toEqual(r.before);
  });
});

describe('Coolify rollback runs the image Coolify kept', () => {
  const IMAGES = ['abc123\tsha256:aaa', 'latest\tsha256:aaa', 'def456\tsha256:bbb', 'def456-build\tsha256:ccc'].join('\n');
  const LISTED = [{ tag: 'def456' }, { tag: 'abc123' }];

  // a Coolify double that rebuilds when the application's configuration is PATCHed, and otherwise runs the kept image
  function rolling(over = {}) {
    const c = coolify({ images: IMAGES, params: { target: MINE }, ...over });
    const state = { running: 'sha256:aaa', rebuilt: false };
    const fetch = c.ctx.fetch;
    c.ctx.fetch = async (url, init) => {
      const path = url.replace('https://coolify.test/api/v1', '');
      if (init.method === 'GET' && path.endsWith('/rollback-images')) {
        c.calls.fetch.push([init.method, path, init.body]);
        return new Response(JSON.stringify(over.listed ?? LISTED), { status: 200 });
      }
      const res = await fetch(url, init);
      if (init.method === 'PATCH' && String(init.body).includes('git_commit_sha')) state.rebuilt = true;
      if (init.method === 'POST' && (path.endsWith('/rollback') || path.includes('/deploy?'))) state.running = state.rebuilt ? 'sha256:rebuilt' : over.landsOn ?? 'sha256:bbb';
      return res;
    };
    const run = c.ctx.run;
    c.ctx.run = async (file, args, opts) => (args[0] === 'inspect' ? { code: 0, stdout: `${state.running}\n`, stderr: '' } : run(file, args, opts));
    c.ctx.sleep = async () => {};
    return { ...c, state };
  }

  it('rolls a git application back through the rollback door, without a PATCH, and reads the image back', async () => {
    const { ctx, calls } = rolling();
    const r = await coolifyActions.rollback(ctx);
    expect(r.ok).toBe(true);
    expect(calls.fetch.some(([m]) => m === 'PATCH')).toBe(false);
    const post = calls.fetch.find(([m]) => m === 'POST');
    expect(post.slice(0, 2)).toEqual(['POST', `/applications/${MINE}/rollback`]);
    expect(JSON.parse(post[2])).toEqual({ commit: 'def456' });
    expect(r.before).toMatchObject({ commit: 'old', imageId: 'sha256:aaa' });
    expect(r.after).toMatchObject({ commit: 'def456', imageId: 'sha256:bbb', kept: { tag: 'def456', imageId: 'sha256:bbb' } });
  });

  it('records the mismatch by name when the container runs another image than the kept one', async () => {
    const { ctx } = rolling({ landsOn: 'sha256:c633febe' });
    const r = await coolifyActions.rollback(ctx);
    expect(r.ok).toBe(false);
    expect(r.result).toMatch(/AGENT_ROLLBACK_IMAGE_MISMATCH/);
    expect(r.result).toMatch(/sha256:bbb/);
    expect(r.after.imageId).toBe('sha256:c633febe');
  });

  it('refuses before any change when Coolify does not list the kept image', async () => {
    const { ctx, calls } = rolling({ listed: [{ tag: 'zzz' }] });
    await expect(coolifyActions.rollback(ctx)).rejects.toThrow(/AGENT_ROLLBACK_IMAGE_NOT_LISTED/);
    expect(calls.fetch.some(([m]) => m === 'PATCH' || m === 'POST')).toBe(false);
  });

  it('a docker-image application is pointed at the kept tag of its own image and read back', async () => {
    const { ctx, calls } = rolling({ app: { docker_registry_image_name: 'ghcr.io/x/app', docker_registry_image_tag: 'abc123' } });
    const r = await coolifyActions.rollback(ctx);
    expect(JSON.parse(calls.fetch.find(([m]) => m === 'PATCH')[2])).toEqual({ docker_registry_image_tag: 'def456' });
    expect(calls.run.find((a) => a[1] === 'images')[2]).toBe('ghcr.io/x/app');
    expect(r.ok).toBe(true);
  });

  it('refuses by name when no other image is kept, and changes nothing', async () => {
    const { ctx, calls } = coolify({ images: 'abc123\tsha256:aaa\nlatest\tsha256:aaa', params: { target: MINE } });
    await expect(coolifyActions.rollback(ctx)).rejects.toThrow(/AGENT_NO_RETAINED_IMAGE/);
    expect(calls.fetch.some(([m]) => m === 'PATCH')).toBe(false);
  });

  it('refuses an undeclared application, a machine with no shell, and a stopped application', async () => {
    await expect(coolifyActions.rollback(coolify({ images: IMAGES, params: { target: 'other123abcd5678efgh9012' } }).ctx)).rejects.toThrow(/AGENT_TARGET_NOT_ALLOWED/);
    await expect(coolifyActions.rollback(coolify({ images: IMAGES, params: { target: MINE }, server: machine({ shell: undefined }) }).ctx)).rejects.toThrow(/AGENT_ACTION_UNSUPPORTED/);
    await expect(coolifyActions.rollback(coolify({ images: IMAGES, running: '', params: { target: MINE } }).ctx)).rejects.toThrow(/AGENT_NO_OWNED_POD/);
  });
});

describe('Coolify backup_db dumps through the host docker and proves the file', () => {
  const backup = (over = {}) => {
    const c = coolify({ params: { target: MINE, db: 'app' }, ...over });
    const toFileCalls = [];
    c.ctx.toFile = async (file, args, path) => { toFileCalls.push([file, ...args, path]); writeFileSync(path, `PGDMP${'x'.repeat(37)}`); return { code: 0, bytes: 42, sha256: 'f'.repeat(64), stderr: '' }; };
    c.ctx.digest = async () => ({ bytes: 42, sha256: 'f'.repeat(64) });
    const run = c.ctx.run;
    c.ctx.run = async (file, args, opts) => (args.includes('pg_restore') ? { code: 0, stdout: '1; table a\n2; table b\n', stderr: '' } : run(file, args, opts));
    return { ...c, toFileCalls };
  };

  it('returns size, sha256 and entries read back, with pg_dump run in the resource container', async () => {
    const { ctx, toFileCalls } = backup({ server: machine({ backupDir: mkdtempSync(join(tmpdir(), 'bk-')) }) });
    const r = await coolifyActions.backup_db(ctx);
    expect(r.ok).toBe(true);
    expect(r.after).toMatchObject({ bytes: 42, sha256: 'f'.repeat(64), entries: 2 });
    expect(toFileCalls[0].slice(0, 5)).toEqual(['docker', 'exec', `${MINE}-20261215T095954`, 'pg_dump', '-U']);
    expect(JSON.stringify(r)).not.toMatch(/PGPASSWORD|tok/);
  });

  it('refuses by name with the real cause, keeps no file, and never writes the message into a dump', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bk-'));
    const { ctx } = backup({ server: machine({ backupDir: dir }) });
    ctx.toFile = async (_f, _a, path) => { writeFileSync(path, 'OCI runtime exec failed: exec: "pg_dump": executable file not found in $PATH'); return { code: 126, bytes: 135, sha256: 'e'.repeat(64), stderr: '' }; };
    await expect(coolifyActions.backup_db(ctx)).rejects.toThrow(/AGENT_BACKUP_DUMP_FAILED.*exit 126.*executable file not found/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses a stderr failure with its exit code and stderr, keeping no file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bk-'));
    const { ctx } = backup({ server: machine({ backupDir: dir }) });
    ctx.toFile = async (_f, _a, path) => { writeFileSync(path, ''); return { code: 1, bytes: 0, sha256: 'e'.repeat(64), stderr: 'pg_dump: error: connection refused' }; };
    await expect(coolifyActions.backup_db(ctx)).rejects.toThrow(/exit 1.*connection refused/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses an application with no pg_dump and no declared network route, naming why, running nothing', async () => {
    const { ctx, toFileCalls } = backup({ noDatabase: true, server: machine({ backupDir: mkdtempSync(join(tmpdir(), 'bk-')) }) });
    const run = ctx.run;
    ctx.run = async (file, args, opts) => (args.includes('--version') ? { code: 126, stdout: '', stderr: 'executable file not found' } : run(file, args, opts));
    await expect(coolifyActions.backup_db(ctx)).rejects.toThrow(/AGENT_BACKUP_NETWORK_UNDECLARED/);
    expect(toFileCalls).toEqual([]);
  });

  it('refuses with no backupDir, no shell, an undeclared target and a missing container, by name', async () => {
    await expect(coolifyActions.backup_db(backup({ server: machine({ backupDir: undefined }) }).ctx)).rejects.toThrow(/AGENT_BACKUP_DIR_UNSET/);
    await expect(coolifyActions.backup_db(backup({ server: machine({ shell: undefined }) }).ctx)).rejects.toThrow(/AGENT_ACTION_UNSUPPORTED/);
    const other = backup(); other.ctx.params = { target: 'other123abcd5678efgh9012', db: 'app' };
    await expect(coolifyActions.backup_db(other.ctx)).rejects.toThrow(/AGENT_TARGET_NOT_ALLOWED/);
    await expect(coolifyActions.backup_db(backup({ running: '' }).ctx)).rejects.toThrow(/AGENT_NO_OWNED_POD/);
  });
});

describe('a Coolify logs read never goes through Coolify\'s logs API (BC-4)', () => {
  it('refuses by name on a machine with no shell, and calls Coolify for nothing', async () => {
    const { ctx, calls } = coolify({ params: { target: MINE }, server: machine({ shell: undefined }) });
    await expect(coolifyActions.logs(ctx)).rejects.toThrow(/AGENT_BROKER_APP_CONTAINERS_UNKNOWN/);
    expect(calls.fetch).toEqual([]);
  });

  it('with a shell, names the app containers from docker and asks Coolify for nothing', async () => {
    const { ctx, calls } = coolify({ params: { target: MINE }, running: '' });
    await expect(coolifyActions.logs(ctx)).rejects.toThrow(/AGENT_BROKER_APP_CONTAINERS_UNKNOWN/);
    expect(calls.run[0].slice(0, 2)).toEqual(['docker', 'ps']);
    expect(calls.fetch).toEqual([]);
  });
});
