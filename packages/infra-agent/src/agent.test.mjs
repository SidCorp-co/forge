// @direct-test-of packages/infra-agent/src/rollback-record.mjs
// @direct-test-of packages/infra-agent/src/access.mjs
// @direct-test-of packages/infra-agent/src/agent.mjs
// @direct-test-of packages/infra-agent/src/params.mjs
// @direct-test-of packages/infra-agent/src/scrub.mjs
// @direct-test-of packages/infra-agent/src/config.mjs
// @direct-test-of packages/infra-agent/src/docker.mjs
// @direct-test-of packages/infra-agent/src/k8s.mjs
// @direct-test-of packages/infra-agent/src/coolify.mjs
// @direct-test-of packages/infra-agent/src/backup.mjs
// @direct-test-of packages/infra-agent/src/exec.mjs
// @direct-test-of packages/infra-agent/bin/forge-infra-agent.mjs

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SERVER_APPROVAL_ACTIONS, SERVER_ENVIRONMENTS, SERVER_KINDS, SERVER_READ_ACTIONS, SERVER_WRITE_ACTIONS } from '@forge/contracts/servers';
import { describe, expect, it } from 'vitest';
import { createAgent, reportable } from './agent.mjs';
import { parseConfig } from './config.mjs';
import { runFile, runToFile } from './exec.mjs';
import { scrub } from './scrub.mjs';
import * as vocabulary from './vocabulary.mjs';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const server = (over = {}) => ({
  kind: 'docker',
  environment: 'dev',
  targets: ['hub-api'],
  ...over,
});
const configOf = (servers, tokenEnv = 'T') => parseConfig({ coreUrl: 'https://core.test', projects: [{ id: PROJECT, tokenEnv, servers }] });

/** A core that lists one approved command, hands a signature at the claim, and records the report. */
function fakeCore(command, { claim = 200 } = {}) {
  const reports = [];
  const calls = [];
  const fetch = async (url, init = {}) => {
    if (new URL(url).pathname.includes('/servers/access-grants')) return new Response(JSON.stringify({ grants: [] }), { status: 200 });
    if (new URL(url).pathname.includes('/servers/session-lines')) return new Response(JSON.stringify({ lines: [] }), { status: 200 });
    const path = new URL(url).pathname.replace(`/api/projects/${PROJECT}/servers/commands`, '');
    calls.push(`${init.method ?? 'GET'} ${path}`);
    expect(init.headers.authorization).toBe('Bearer tok-secret-value');
    if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ commands: [command] }), { status: 200 });
    if (path.endsWith('/claim')) {
      return claim === 200
        ? new Response(JSON.stringify({ ok: true, command, signature: 'ab'.repeat(32) }), { status: 200 })
        : new Response(JSON.stringify({ code: 'SERVER_COMMAND_NOT_READY' }), { status: claim });
    }
    reports.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  return { fetch, reports, calls };
}

const cmd = (over = {}) => ({
  id: '22222222-2222-4222-8222-222222222222',
  server: 'hub-dev',
  environment: 'dev',
  action: 'restart',
  params: { target: 'hub-api' },
  ...over,
});

const inspectJson = (started, running = true) =>
  JSON.stringify([{ State: { Status: running ? 'running' : 'exited', Running: running, StartedAt: started, Health: null }, RestartCount: 0, Image: 'sha256:abcdef0123456789abcdef', Config: { Image: 'hub:1' } }]);

function dockerRun(log, startedSeq = ['t1', 't2']) {
  let i = 0;
  return async (file, args) => {
    log.push([file, ...args]);
    if (args[0] === 'inspect') return { code: 0, stdout: inspectJson(startedSeq[Math.min(i++, startedSeq.length - 1)]), stderr: '' };
    return { code: 0, stdout: 'hub-api\n', stderr: '' };
  };
}

describe('the agent runs a named command and reports it under core’s signature', () => {
  it('claims once, restarts the container, and reports before and after (BC-5, BC-7)', async () => {
    const core = fakeCore(cmd());
    const log = [];
    const agent = createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: dockerRun(log) });
    const done = await agent.tick();
    expect(done).toEqual([{ id: cmd().id, action: 'restart', ok: true, reported: true }]);
    expect(core.calls).toEqual(['GET ', `POST /${cmd().id}/claim`, `POST /${cmd().id}/report`]);
    expect(core.reports[0]).toMatchObject({ signature: 'ab'.repeat(32), ok: true, before: { startedAt: 't1' }, after: { startedAt: 't2' } });
    expect(log.map((a) => a.slice(0, 2).join(' '))).toEqual(['docker inspect', 'docker restart', 'docker inspect']);
  });

  it('reports a restart whose container did not come back as failed', async () => {
    const core = fakeCore(cmd());
    const run = async (_f, args) =>
      args[0] === 'inspect'
        ? { code: 0, stdout: inspectJson('t', args.length > 0 && core.calls.length > 99), stderr: '' }
        : { code: 0, stdout: '', stderr: '' };
    const agent = createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run });
    await agent.tick();
    expect(core.reports[0].ok).toBe(false);
    expect(core.reports[0].result).toContain('did not come back running');
  });

  it('leaves a machine it does not hold alone, without claiming it', async () => {
    const core = fakeCore(cmd({ server: 'other-machine' }));
    const agent = createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: dockerRun([]) });
    expect((await agent.tick())[0].skipped).toContain('not held');
    expect(core.calls).toEqual(['GET ']);
  });

  it('does not run a command whose environment differs from the machine it holds', async () => {
    const core = fakeCore(cmd({ environment: 'prod' }));
    const log = [];
    const agent = createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: dockerRun(log) });
    expect((await agent.tick())[0].skipped).toContain('environment differs');
    expect(log).toEqual([]);
    expect(core.calls).toEqual(['GET ']);
  });

  it('runs nothing when core refuses the claim', async () => {
    const core = fakeCore(cmd(), { claim: 409 });
    const log = [];
    const agent = createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: dockerRun(log) });
    expect((await agent.tick())[0].skipped).toContain('SERVER_COMMAND_NOT_READY');
    expect(log).toEqual([]);
    expect(core.reports).toEqual([]);
  });
});

describe('only named commands with checked parameters run (BC-8 and no free shell)', () => {
  const refuse = async (command, servers = { 'hub-dev': server() }) => {
    const core = fakeCore(command);
    const log = [];
    const agent = createAgent(configOf(servers), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: dockerRun(log) });
    await agent.tick();
    return { report: core.reports[0], log };
  };

  it('refuses a container outside the configured targets, before any process starts', async () => {
    const { report, log } = await refuse(cmd({ params: { target: 'someone-elses-db' } }));
    expect(report.ok).toBe(false);
    expect(report.result).toContain('AGENT_TARGET_NOT_ALLOWED');
    expect(log).toEqual([]);
  });

  it('refuses a parameter the action does not take, naming it', async () => {
    const { report, log } = await refuse(cmd({ params: { target: 'hub-api', shell: 'rm -rf /' } }));
    expect(report.result).toContain('AGENT_PARAM_UNKNOWN');
    expect(report.result).toContain('"shell"');
    expect(log).toEqual([]);
  });

  it('refuses a target that would read as a flag', async () => {
    const { report } = await refuse(cmd({ params: { target: '--privileged' } }), { 'hub-dev': server({ targets: ['--privileged'] }) });
    expect(report.result).toContain('AGENT_PARAM_INVALID');
  });

  it('refuses an action the kind has no executor for, naming the kind', async () => {
    const { report } = await refuse(cmd({ action: 'set_env', params: { target: 'hub-api', env: { A: 'b' } } }));
    expect(report.ok).toBe(false);
    expect(report.result).toContain('AGENT_ACTION_UNSUPPORTED');
    expect(report.result).toContain('docker');
  });

  it('refuses a host that lists no way to run commands, naming the config it lacks', async () => {
    const { report, log } = await refuse(cmd({ action: 'status', params: { target: 'hub-api' } }), { 'hub-dev': server({ kind: 'host' }) });
    expect(report.result).toContain('AGENT_HOST_EXEC_NOT_CONFIGURED');
    expect(log).toEqual([]);
  });
});

describe('what leaves the machine carries no secret (BC-8)', () => {
  it('scrubs credentials out of a log and out of the agent’s own held values', () => {
    const text = 'start\nDATABASE_PASSWORD=hunter2hunter2\nAuthorization: Bearer abcdefghijklmnop\npostgres://u:pw12345@db/x\nheld tok-secret-value end';
    const out = scrub(text, ['tok-secret-value']);
    expect(out).not.toMatch(/hunter2|abcdefghijklmnop|pw12345|tok-secret-value/);
    expect(out).toContain('start');
  });

  it('drops a key named like a secret from a before/after object, at any depth', () => {
    const out = reportable({ ok: 1, env: { DB_PASSWORD: 'x', LEVEL: 'debug' }, list: [{ api_key: 'k', fine: 'Bearer abcdefghijklmnop' }] }, []);
    expect(JSON.stringify(out)).not.toMatch(/PASSWORD|api_key|abcdefghijklmnop/);
    expect(out.env.LEVEL).toBe('debug');
  });

  it('a container log with a password is scrubbed before it is reported', async () => {
    const core = fakeCore(cmd({ action: 'logs', params: { target: 'hub-api' } }));
    const run = async () => ({ code: 0, stdout: 'ready\nPASSWORD=correct-horse-battery', stderr: '' });
    const agent = createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run });
    await agent.tick();
    expect(core.reports[0].result).toContain('ready');
    expect(core.reports[0].result).not.toContain('correct-horse');
  });

  it('refuses a config that holds a secret value instead of naming where it lives', () => {
    expect(() => configOf({ s: server({ kind: 'coolify', url: 'https://c', tokenEnv: 'X', token: 'abc' }) })).toThrow(/holds a secret value/);
  });
});

describe('a machine shared by services lets each command touch its own service’s targets only (BC-29)', () => {
  const shared = () =>
    server({
      targets: ['catalog-api', 'catalog-web', 'sso-api'],
      services: { 'catalog-cnw': { targets: ['catalog-api', 'catalog-web'] }, 'sso-main': { targets: ['sso-api'] } },
    });
  const run = async (command) => {
    const core = fakeCore(command);
    const log = [];
    const agent = createAgent(configOf({ 'hub-dev': shared() }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: dockerRun(log) });
    await agent.tick();
    return { report: core.reports[0], log };
  };

  it('runs a command on a target its own service lists', async () => {
    const { report, log } = await run(cmd({ service: 'catalog-cnw', params: { target: 'catalog-web' } }));
    expect(report.ok).toBe(true);
    expect(log.map((a) => a[1])).toEqual(['inspect', 'restart', 'inspect']);
  });

  it('refuses a target that belongs to another service of the same machine, before any process starts', async () => {
    const { report, log } = await run(cmd({ service: 'catalog-cnw', params: { target: 'sso-api' } }));
    expect(report.ok).toBe(false);
    expect(report.result).toContain('AGENT_TARGET_NOT_ALLOWED');
    expect(report.result).toContain('catalog-cnw');
    expect(log).toEqual([]);
  });

  it('refuses a service the host did not list, naming it and the machine', async () => {
    const { report, log } = await run(cmd({ service: 'billing', params: { target: 'catalog-api' } }));
    expect(report.result).toContain('AGENT_SERVICE_NOT_HELD');
    expect(report.result).toContain('billing');
    expect(report.result).toContain('hub-dev');
    expect(log).toEqual([]);
  });

  it('refuses a command naming no service on a machine whose host lists its services', async () => {
    const { report, log } = await run(cmd({ service: null, params: { target: 'catalog-api' } }));
    expect(report.result).toContain('AGENT_SERVICE_REQUIRED');
    expect(log).toEqual([]);
  });

  it('refuses a config whose service lists a target the machine does not', () => {
    expect(() => configOf({ s: server({ services: { web: { targets: ['not-a-machine-target'] } } }) })).toThrow(/services\.web\.targets.*not-a-machine-target/);
    expect(() => configOf({ s: server({ services: { Web: { targets: ['hub-api'] } } }) })).toThrow(/services\.Web.*lower-case/);
    expect(() => configOf({ s: server({ services: { web: { targets: [] } } }) })).toThrow(/services\.web\.targets/);
  });

  it('keeps the machine-wide list for a machine that lists no services', async () => {
    const core = fakeCore(cmd({ service: 'anything', params: { target: 'hub-api' } }));
    const agent = createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: dockerRun([]) });
    await agent.tick();
    expect(core.reports[0].ok).toBe(true);
  });
});

describe('kubernetes: namespace and cluster are the config’s, never a parameter', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'forge-infra-k8s-state-'));
  const k = server({ kind: 'k8s', environment: 'stg', namespace: 'catalog', kubeconfig: '/etc/k.cfg', targets: ['deployment/worker'], stateDir });
  const deployment = JSON.stringify({
    metadata: { generation: 3 },
    spec: { replicas: 2, selector: { matchLabels: { app: 'worker' } }, template: { spec: { containers: [{ name: 'w', image: 'catalog/w:1', command: ['old'] }] } } },
    status: { readyReplicas: 2 },
  });
  const pods = (n) => JSON.stringify({ items: [{ status: { containerStatuses: [{ restartCount: n }] } }] });

  it('sets a command with a JSON patch on the named container and waits for the rollout (BC-12)', async () => {
    const core = fakeCore(cmd({ server: 'catalog-stg', environment: 'stg', action: 'set_command', params: { target: 'deployment/worker', command: ['node', 'worker.js'] } }));
    const log = [];
    const run = async (file, args) => {
      log.push([file, ...args]);
      if (args.includes('pods')) return { code: 0, stdout: pods(1), stderr: '' };
      if (args.includes('json')) return { code: 0, stdout: deployment, stderr: '' };
      return { code: 0, stdout: 'ok', stderr: '' };
    };
    const agent = createAgent(configOf({ 'catalog-stg': k }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run });
    await agent.tick();
    const patch = log.find((a) => a.includes('patch'));
    expect(patch.slice(0, 5)).toEqual(['kubectl', '--kubeconfig', '/etc/k.cfg', '-n', 'catalog']);
    expect(JSON.parse(patch[patch.indexOf('-p') + 1])).toEqual([{ op: 'add', path: '/spec/template/spec/containers/0/command', value: ['node', 'worker.js'] }]);
    expect(log.some((a) => a.includes('rollout') && a.includes('status'))).toBe(true);
    expect(core.reports[0]).toMatchObject({ ok: true, before: { restarts: 1, commands: { w: ['old'] } } });
  });

  it('refuses a namespace parameter', async () => {
    const core = fakeCore(cmd({ server: 'catalog-stg', environment: 'stg', action: 'restart', params: { target: 'deployment/worker', namespace: 'kube-system' } }));
    const log = [];
    const agent = createAgent(configOf({ 'catalog-stg': k }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: async (f, a) => (log.push([f, ...a]), { code: 0, stdout: '', stderr: '' }) });
    await agent.tick();
    expect(core.reports[0].result).toContain('AGENT_PARAM_UNKNOWN');
    expect(log).toEqual([]);
  });

  it('reports a failed rollout as failed first, not as done', async () => {
    const core = fakeCore(cmd({ server: 'catalog-stg', environment: 'stg', action: 'set_command', params: { target: 'deployment/worker', command: ['node'] } }));
    const run = async (_f, args) => {
      if (args.includes('pods')) return { code: 0, stdout: pods(0), stderr: '' };
      if (args.includes('json')) return { code: 0, stdout: deployment, stderr: '' };
      if (args.includes('status')) return { code: 1, stdout: '', stderr: 'timed out waiting' };
      return { code: 0, stdout: 'ok', stderr: '' };
    };
    const agent = createAgent(configOf({ 'catalog-stg': k }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run });
    await agent.tick();
    expect(core.reports[0].ok).toBe(false);
    expect(core.reports[0].result).toMatch(/^FAILED: the rollout of deployment\/worker did not finish: timed out waiting/);
  });

  it('ISS-2189: a restart reports the restarts of the pods that served before and of the pods serving now, a terminating old pod counting for neither', async () => {
    const core = fakeCore(cmd({ server: 'catalog-stg', environment: 'stg', action: 'restart', params: { target: 'deployment/worker' } }));
    const pod = (n, extra = {}) => ({ metadata: extra, status: { containerStatuses: [{ restartCount: n }] } });
    let restarted = false;
    const run = async (_f, args) => {
      if (args.includes('restart')) restarted = true;
      if (args.includes('pods')) {
        const items = restarted ? [pod(171, { deletionTimestamp: '2026-12-24T10:00:00Z' }), pod(0), pod(0)] : [pod(100), pod(71)];
        return { code: 0, stdout: JSON.stringify({ items }), stderr: '' };
      }
      if (args.includes('json')) return { code: 0, stdout: deployment, stderr: '' };
      return { code: 0, stdout: 'ok', stderr: '' };
    };
    await createAgent(configOf({ 'catalog-stg': k }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run }).tick();
    const { result, before, after } = core.reports[0];
    expect(before).toMatchObject({ restarts: 171, pods: 2 });
    expect(after).toMatchObject({ restarts: 0, pods: 2 });
    expect(result).toContain('Restarts of the 2 pods that served before: 171.');
    expect(result).toContain('Restarts of the 2 pods serving now: 0');
    expect(result).not.toContain('171 -> 171');
  });

  it('a refused change opens with what failed, never with the success sentence', async () => {
    const core = fakeCore(cmd({ server: 'catalog-stg', environment: 'stg', action: 'deploy', params: { target: 'deployment/worker', image: 'catalog/w:2' } }));
    const log = [];
    const run = async (_f, args) => {
      log.push(args);
      if (args.includes('pods')) return { code: 0, stdout: pods(0), stderr: '' };
      if (args.includes('json')) return { code: 0, stdout: deployment, stderr: '' };
      if (args.includes('image')) return { code: 1, stdout: '', stderr: 'forbidden: cannot patch deployments' };
      return { code: 0, stdout: 'ok', stderr: '' };
    };
    const agent = createAgent(configOf({ 'catalog-stg': k }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run });
    await agent.tick();
    const { ok, result } = core.reports[0];
    expect(ok).toBe(false);
    expect(result).toMatch(/^FAILED: kubectl set image of deployment\/worker exited 1: forbidden/);
    expect(result.indexOf('FAILED')).toBeLessThan(result.indexOf('image set to'));
    expect(log.some((a) => a.includes('status'))).toBe(false);
  });

  describe('rollback re-applies the spec the agent recorded, and reads no ReplicaSet', () => {
    const withSecret = JSON.stringify({
      metadata: { generation: 3 },
      spec: {
        replicas: 2,
        selector: { matchLabels: { app: 'worker' } },
        template: { spec: { containers: [{ name: 'w', image: 'catalog/w:1', command: ['old'], env: [{ name: 'MODE', value: 'blue' }, { name: 'DB_PASSWORD', value: 'hunter2-hunter2' }] }] } },
      },
      status: { readyReplicas: 2 },
    });
    /** A scoped service account: it may get and patch the workload and its pods and list no replicaset. */
    const scoped = (log, { patchFails = false } = {}) => async (_f, args, opts = {}) => {
      const entry = { args, stdin: opts.stdin };
      log.push(entry);
      const pf = args.find((a) => a.startsWith('--patch-file='));
      if (pf) {
        // kubectl cannot open a socket as a file (ENXIO): a child spawned with a piped stdin hands it one as /dev/stdin
        const path = pf.slice('--patch-file='.length);
        if (path === '/dev/stdin' || opts.stdin !== undefined) return { code: 1, stdout: '', stderr: `error: open ${path}: no such device or address (ENXIO)` };
        entry.patchPath = path;
        entry.patchMode = statSync(path).mode & 0o777;
        entry.patchDirMode = statSync(dirname(path)).mode & 0o777;
        entry.patchBody = readFileSync(path, 'utf8');
      }
      if (args.includes('replicasets') || (args.includes('rollout') && args.includes('undo'))) {
        return { code: 1, stdout: '', stderr: 'forbidden: User cannot list resource "replicasets"' };
      }
      if (args.includes('pods')) return { code: 0, stdout: pods(0), stderr: '' };
      if (args.includes('json')) return { code: 0, stdout: withSecret, stderr: '' };
      if (args.includes('patch') && patchFails) return { code: 1, stdout: '', stderr: 'denied' };
      return { code: 0, stdout: 'ok', stderr: '' };
    };
    const order = async (action, params, run) => {
      const core = fakeCore(cmd({ server: 'catalog-stg', environment: 'stg', action, params: { target: 'deployment/worker', ...params } }));
      await createAgent(configOf({ 'catalog-stg': k }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run }).tick();
      return core.reports[0];
    };
    const recordFile = () => join(stateDir, 'k8s-rollback', 'catalog-stg', 'deployment__worker.json');

    it('records before a change, then restores that spec through a patch, never rollout undo or a replicaset', async () => {
      const log = [];
      const run = scoped(log);
      const changed = await order('set_env', { env: { MODE: 'green' } }, run);
      expect(changed.ok).toBe(true);
      expect(statSync(recordFile()).mode & 0o777).toBe(0o600);
      expect(readFileSync(recordFile(), 'utf8')).toContain('hunter2-hunter2');
      log.length = 0;
      const back = await order('rollback', {}, run);
      expect(back.ok).toBe(true);
      expect(log.some((c) => c.args.includes('replicasets') || c.args.includes('undo'))).toBe(false);
      const patch = log.find((c) => c.args.includes('patch'));
      expect(patch.args).not.toContain('hunter2-hunter2');
      expect(JSON.parse(patch.patchBody)[0]).toMatchObject({ op: 'replace', path: '/spec/template' });
      expect(JSON.parse(patch.patchBody)[0].value.spec.containers[0].image).toBe('catalog/w:1');
      // a file of its own, owner-only, in a directory of its own, gone afterwards; never stdin
      expect(patch.stdin).toBeUndefined();
      expect(patch.patchMode).toBe(0o600);
      expect(patch.patchDirMode).toBe(0o700);
      expect(existsSync(patch.patchPath)).toBe(false);
      expect(existsSync(dirname(patch.patchPath))).toBe(false);
      expect(back.result).toContain('rolled back to the spec recorded');
      expect(back.result).toContain('MODE');
      expect(JSON.stringify(back)).not.toContain('hunter2');
      expect(JSON.stringify(back)).not.toContain('DB_PASSWORD');
    });

    describe('ISS-2323: a moving tag does not prove the same image ran, so the pods’ image ids are kept', () => {
      const KEPT = `sha256:${'a1'.repeat(32)}`;
      const NEWER = `sha256:${'b2'.repeat(32)}`;
      /** Pods run `ran()`; the workload names the tag `catalog/w:1` whatever image that tag points at. */
      const cluster = (log, ran) => {
        const inner = scoped(log);
        return async (f, args, o) => {
          if (args.includes('pods')) return { code: 0, stdout: JSON.stringify({ items: [{ status: { containerStatuses: [{ name: 'w', restartCount: 0, imageID: `docker-pullable://docker.io/catalog/w@${ran()}` }] } }] }), stderr: '' };
          return inner(f, args, o);
        };
      };
      const run = async (lands) => {
        let now = KEPT;
        await order('set_env', { env: { MODE: 'green' } }, cluster([], () => now));
        now = NEWER;
        const log = [];
        let patched = false;
        const inner = cluster(log, () => (patched ? lands : now));
        const back = await order('rollback', {}, async (f, args, o) => {
          if (args.includes('patch')) patched = true;
          return inner(f, args, o);
        });
        return { back, patch: log.find((c) => c.args.includes('patch')) };
      };

      it('restores the recorded image pinned by the digest it ran as, and the record carries it', async () => {
        const { back, patch } = await run(KEPT);
        expect(JSON.parse(patch.patchBody)[0].value.spec.containers[0].image).toBe(`catalog/w@${KEPT}`);
        expect(back.ok).toBe(true);
        expect(back.after.kept).toMatchObject({ images: { w: `catalog/w@${KEPT}` } });
        expect(back.after.imageIds).toEqual({ w: `docker.io/catalog/w@${KEPT}` });
        expect(back.before.imageIds).toEqual({ w: `docker.io/catalog/w@${NEWER}` });
      });

      it('fails by name when the pods run another image than the one kept', async () => {
        const { back } = await run(NEWER);
        expect(back.ok).toBe(false);
        expect(back.result).toMatch(/^AGENT_ROLLBACK_IMAGE_MISMATCH: container w /);
      });

      it('says which image is known by tag only, where the record holds no image id', async () => {
        await order('set_env', { env: { MODE: 'green' } }, scoped([]));
        const back = await order('rollback', {}, scoped([]));
        expect(back.ok).toBe(true);
        expect(back.after.kept).toMatchObject({ images: { w: 'catalog/w:1' }, byTagOnly: ['w'] });
        expect(back.result).toContain('kept by tag only: w');
      });
    });

    it('refuses a rollback with no recorded spec by name, and does not fall back to rollout undo', async () => {
      const other = mkdtempSync(join(tmpdir(), 'forge-infra-k8s-empty-'));
      const log = [];
      const core = fakeCore(cmd({ server: 'catalog-stg', environment: 'stg', action: 'rollback', params: { target: 'deployment/worker' } }));
      await createAgent(configOf({ 'catalog-stg': { ...k, stateDir: other } }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: scoped(log) }).tick();
      expect(core.reports[0].ok).toBe(false);
      expect(core.reports[0].result).toMatch(/^AGENT_ROLLBACK_NO_RECORD: no spec of deployment\/worker is recorded on catalog-stg/);
      expect(log.some((c) => c.args.includes('undo') || c.args.includes('patch'))).toBe(false);
      rmSync(other, { recursive: true, force: true });
    });

    it('removes the patch file and its directory when kubectl fails, and prints no env value', async () => {
      await order('set_env', { env: { MODE: 'green' } }, scoped([]));
      let path;
      const back = await order('rollback', {}, async (f, args, o) => {
        const pf = args.find((a) => a.startsWith('--patch-file='));
        if (pf) {
          path = pf.slice('--patch-file='.length);
          return { code: 1, stdout: '', stderr: 'denied' };
        }
        return scoped([])(f, args, o);
      });
      expect(back.ok).toBe(false);
      expect(path).toBeTruthy();
      expect(existsSync(path)).toBe(false);
      expect(existsSync(dirname(path))).toBe(false);
      expect(JSON.stringify(back)).not.toContain('hunter2');
    });

    it('a change whose own patch fails leaves the earlier record in place', async () => {
      await order('set_env', { env: { MODE: 'green' } }, scoped([]));
      const before = readFileSync(recordFile(), 'utf8');
      const bad = await order('deploy', { image: 'catalog/w:9' }, async (f, args, o) => (args.includes('image') ? { code: 1, stdout: '', stderr: 'denied' } : scoped([])(f, args, o)));
      expect(bad.ok).toBe(false);
      expect(readFileSync(recordFile(), 'utf8')).toBe(before);
    });

    it('refuses a change by name when its spec cannot be recorded, before kubectl changes anything', async () => {
      const log = [];
      const notADir = join(stateDir, 'a-file');
      writeFileSync(notADir, 'x');
      const core = fakeCore(cmd({ server: 'catalog-stg', environment: 'stg', action: 'set_command', params: { target: 'deployment/worker', command: ['x'] } }));
      await createAgent(configOf({ 'catalog-stg': { ...k, stateDir: notADir } }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: scoped(log) }).tick();
      expect(core.reports[0].result).toMatch(/^AGENT_ROLLBACK_RECORD_UNWRITABLE/);
      expect(log.some((c) => c.args.includes('patch'))).toBe(false);
    });
  });
});

describe('ISS-2189: an exec result longer than the shown limit says it was cut', () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1} of the output`).join('\n');
  const execOf = async (stdout) => {
    const core = fakeCore(cmd({ action: 'exec', params: { target: 'hub-api', command: ['seq', '1', '300'] } }));
    const run = async () => ({ code: 0, stdout, stderr: '' });
    await createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run }).tick();
    return core.reports[0].result;
  };

  it('names the lines shown of the lines held and how to read the rest, inside the report limit', async () => {
    const result = await execOf(lines(300));
    expect(result.length).toBeLessThanOrEqual(4000);
    const m = /^\[cut: last (\d+) of 300 lines shown/.exec(result);
    expect(m).not.toBeNull();
    const shown = Number(m[1]);
    expect(shown).toBeLessThan(300);
    expect(result.split('\n').length - 1).toBe(shown);
    expect(result).toContain('line 300 of the output');
    expect(result).toContain('rerun the command narrower');
  });

  it('leaves output that fits untouched, with no marker', async () => {
    const result = await execOf(lines(20));
    expect(result).toBe(lines(20));
  });
});

describe('ISS-2338: an exec reports its exit code, readable in the history afterwards', () => {
  it.each([0, 3])('reports exit %i as after.exitCode', async (code) => {
    const core = fakeCore(cmd({ action: 'exec', params: { target: 'hub-api', command: ['php', 'artisan', 'catalog:sync'] } }));
    const run = async () => ({ code, stdout: 'done', stderr: '' });
    await createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run }).tick();
    expect(core.reports[0].after).toEqual({ exitCode: code, timedOut: false });
    expect(core.reports[0].exitCode).toBe(code);
    expect(core.reports[0].ok).toBe(code === 0);
  });

  it('a succeeded exec reports its exit code as its own field, kept when core refuses the report and it is sent again without before and after (c3)', async () => {
    const core = fakeCore(cmd({ action: 'exec', params: { target: 'hub-api', command: ['ls', '-la'] } }));
    const fetch = async (url, init = {}) => {
      if (new URL(url).pathname.endsWith('/report') && JSON.parse(init.body).after) {
        core.reports.push({ refused: true });
        return new Response(JSON.stringify({ code: 'SERVER_COMMAND_PARAM_SHAPE' }), { status: 422 });
      }
      return core.fetch(url, init);
    };
    const run = async () => ({ code: 0, stdout: 'total 0', stderr: '' });
    await createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch, run, sleep: async () => {} }).tick();
    const kept = core.reports[core.reports.length - 1];
    expect(kept).toMatchObject({ ok: true, after: null, exitCode: 0 });
  });

  it('a status order started no process, so its report carries no exit code', async () => {
    const core = fakeCore(cmd({ action: 'restart', params: { target: 'hub-api' } }));
    const run = async () => ({ code: 0, stdout: '', stderr: '' });
    await createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run }).tick();
    expect(core.reports[0]).not.toHaveProperty('exitCode');
  });
});

describe('coolify: the API token is the host’s and never reported', () => {
  it('restarts an application with the host’s token and says nothing of it', async () => {
    const core = fakeCore(cmd({ server: 'sso', environment: 'dev', action: 'restart', params: { target: 'app-uuid' } }));
    const seen = [];
    const fetch = async (url, init) => {
      if (String(url).startsWith('https://coolify.test')) {
        seen.push([init.method, new URL(url).pathname, init.headers.authorization]);
        return new Response(JSON.stringify({ name: 'sso', status: 'running' }), { status: 200 });
      }
      return core.fetch(url, init);
    };
    const s = server({ kind: 'coolify', url: 'https://coolify.test', tokenEnv: 'CT', targets: ['app-uuid'] });
    const agent = createAgent(configOf({ sso: s }), { env: { T: 'tok-secret-value', CT: 'coolify-key-0123456789' }, fetch });
    await agent.tick();
    expect(seen.map((x) => x.slice(0, 2))).toEqual([['GET', '/api/v1/applications/app-uuid'], ['POST', '/api/v1/applications/app-uuid/restart'], ['GET', '/api/v1/applications/app-uuid']]);
    expect(seen[0][2]).toBe('Bearer coolify-key-0123456789');
    expect(JSON.stringify(core.reports)).not.toContain('coolify-key');
  });

  it('names the missing host key instead of calling out', async () => {
    const core = fakeCore(cmd({ server: 'sso', action: 'status', params: { target: 'app-uuid' } }));
    const s = server({ kind: 'coolify', url: 'https://coolify.test', tokenEnv: 'CT', targets: ['app-uuid'] });
    const agent = createAgent(configOf({ sso: s }), { env: { T: 'tok-secret-value' }, fetch: core.fetch });
    await agent.tick();
    expect(core.reports[0].result).toContain('AGENT_HOST_KEY_MISSING');
  });
});

describe('a database backup answers its size and sha256 and is read back (BC-9)', () => {
  it('streams the dump to a file, hashes it, and lists it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'infra-agent-'));
    try {
      const core = fakeCore(cmd({ action: 'backup_db', params: { target: 'hub-api', db: 'hub' } }));
      const calls = [];
      const toFile = async (file, args, path) => {
        calls.push([file, ...args]);
        writeFileSync(path, 'PGDMP-bytes');
        const { createHash } = await import('node:crypto');
        return { code: 0, bytes: 11, sha256: createHash('sha256').update('PGDMP-bytes').digest('hex'), stderr: '' };
      };
      const run = async (f, args, opts) => {
        calls.push([f, ...args, `stdin:${opts?.stdinPath ? 'file' : 'none'}`]);
        return { code: 0, stdout: '; header\n1; 1 table\n2; 2 index\n', stderr: '' };
      };
      const agent = createAgent(configOf({ 'hub-dev': server({ backupDir: dir }) }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run, toFile });
      await agent.tick();
      expect(calls[0]).toEqual(['docker', 'exec', 'hub-api', 'pg_dump', '--version', 'stdin:none']);
      expect(calls[1]).toEqual(['docker', 'exec', 'hub-api', 'pg_dump', '-U', 'postgres', '-Fc', 'hub']);
      expect(calls[2]).toContain('pg_restore');
      const after = core.reports[0].after;
      expect(core.reports[0].ok).toBe(true);
      expect(after).toMatchObject({ bytes: 11, entries: 2 });
      expect(after.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(readFileSync(join(dir, after.file), 'utf8')).toBe('PGDMP-bytes');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails a backup whose file read back from disk differs from what was streamed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'infra-agent-'));
    try {
      const core = fakeCore(cmd({ action: 'backup_db', params: { target: 'hub-api', db: 'hub' } }));
      const toFile = async (_f, _a, path) => (writeFileSync(path, 'PGDMP-changed'), { code: 0, bytes: 11, sha256: 'a'.repeat(64), stderr: '' });
      const agent = createAgent(configOf({ 'hub-dev': server({ backupDir: dir }) }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: async () => ({ code: 0, stdout: '1; x', stderr: '' }), toFile });
      await agent.tick();
      expect(core.reports[0].ok).toBe(false);
      expect(core.reports[0].result).toContain('differs');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a backup on a machine with no backup directory', async () => {
    const core = fakeCore(cmd({ action: 'backup_db', params: { target: 'hub-api', db: 'hub' } }));
    const agent = createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: async () => ({ code: 0, stdout: '', stderr: '' }) });
    await agent.tick();
    expect(core.reports[0].result).toContain('AGENT_BACKUP_DIR_UNSET');
  });
});

describe('the process runner', () => {
  it('runs a file with an argument list and never a shell', async () => {
    const r = await runFile(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', '$(echo injected); ls']);
    expect(r.stdout).toBe('$(echo injected); ls');
  });

  it('kills a process that outlives its time limit', async () => {
    const r = await runFile(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { timeoutMs: 200 });
    expect(r.timedOut).toBe(true);
  });

  it('counts and hashes a stream written to a file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'infra-agent-'));
    try {
      const r = await runToFile(process.execPath, ['-e', 'process.stdout.write("abc")'], join(dir, 'o'));
      expect(r).toMatchObject({ code: 0, bytes: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the command line', () => {
  it('refuses a call without a config, naming the usage', async () => {
    const r = await runFile(process.execPath, [new URL('../bin/forge-infra-agent.mjs', import.meta.url).pathname]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('usage: forge-infra-agent <config.json> [--once]');
  });

  it('refuses a config that holds a secret, before it polls anything', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'infra-agent-'));
    try {
      const path = join(dir, 'c.json');
      writeFileSync(path, JSON.stringify({ coreUrl: 'https://c.test', projects: [{ id: PROJECT, tokenEnv: 'T', servers: { s: { kind: 'coolify', environment: 'dev', targets: ['a'], url: 'https://x', tokenEnv: 'X', password: 'p' } } }] }));
      const r = await runFile(process.execPath, [new URL('../bin/forge-infra-agent.mjs', import.meta.url).pathname, path, '--once']);
      expect(r.code).not.toBe(0);
      expect(r.stderr).toContain('holds a secret value');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the agent and core agree on the closed lists', () => {
  it('holds the kinds, environments and actions equal to the contract', () => {
    expect(vocabulary.SERVER_KINDS).toEqual([...SERVER_KINDS]);
    expect(vocabulary.SERVER_ENVIRONMENTS).toEqual([...SERVER_ENVIRONMENTS]);
    expect(vocabulary.SERVER_ACTIONS).toEqual([...SERVER_READ_ACTIONS, ...SERVER_WRITE_ACTIONS, ...SERVER_APPROVAL_ACTIONS]);
  });
});

describe('scoped access grants on the host (BC-27, BC-28)', () => {
  const GRANT = '33333333-3333-4333-8333-333333333333';
  const grantOf = (over = {}) => ({
    id: GRANT,
    server: 'hub-prod',
    environment: 'prod',
    kind: 'db_readonly',
    scope: { database: 'hub' },
    expiresAt: '2030-01-01T00:00:00.000Z',
    ...over,
  });
  const servers = (dir, over = {}) => ({
    'hub-prod': server({ environment: 'prod', handoffDir: dir, databases: { hub: { container: 'hub-pg', host: '10.0.0.5', tunnel: 'ssh -L 5433:10.0.0.5:5432 bastion' } }, ...over }),
  });

  /** A core that lists the given grants by query and records every call and body. */
  function accessCore(lists, { claimed = grantOf() } = {}) {
    const calls = [];
    const bodies = [];
    const fetch = async (url, init = {}) => {
      const u = new URL(url);
      if (!u.pathname.includes('/servers/access-grants')) return new Response(JSON.stringify({ commands: [] }), { status: 200 });
      const path = u.pathname.split('/servers/access-grants')[1] + u.search;
      calls.push(`${init.method ?? 'GET'} ${path}`);
      if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ grants: lists[u.search] ?? [] }), { status: 200 });
      if (init.body) bodies.push(JSON.parse(init.body));
      if (path.endsWith('/claim')) return new Response(JSON.stringify({ ok: true, grant: claimed, signature: 'cd'.repeat(32) }), { status: 200 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    return { fetch, calls, bodies };
  }

  const agentOf = (dir, core, runs, over) =>
    createAgent(configOf(servers(dir, over)), {
      env: { T: 'tok' },
      fetch: core.fetch,
      run: async (file, args, opts) => {
        runs.push({ file, args, stdin: opts?.stdin });
        return { code: 0, stdout: '', stderr: '' };
      },
    });

  it('mints a read-only role with the password on stdin, writes a 0600 file, and reports only the handle and path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'handoff-'));
    try {
      const core = accessCore({ '?state=approved': [grantOf()] });
      const runs = [];
      await agentOf(dir, core, runs).tick();
      const report = core.bodies.find((b) => 'signature' in b);
      expect(report).toMatchObject({ ok: true });
      expect(report.handle).toMatch(/^forge_ro_[a-f0-9]{8}$/);
      expect(report.handoffPath).toBe(join(dir, `${report.handle}.env`));
      const file = readFileSync(report.handoffPath, 'utf8');
      const password = /PGPASSWORD=(\S+)/.exec(file)[1];
      expect(file).toContain('PGHOST=10.0.0.5');
      expect(file).toContain('ssh -L 5433');
      expect(statSync(report.handoffPath).mode & 0o777).toBe(0o600);
      // the value rides in stdin to psql and nowhere else: not argv, not what core was sent
      expect(runs[0].stdin).toContain(password);
      expect(runs[0].stdin).toContain('default_transaction_read_only = on');
      expect(JSON.stringify(runs.map((r) => r.args))).not.toContain(password);
      expect(JSON.stringify(core.bodies)).not.toContain(password);
      expect(JSON.stringify(core.calls)).not.toContain(password);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a database the host did not list, reporting the failure by name and writing no file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'handoff-'));
    try {
      const claimed = grantOf({ scope: { database: 'billing' } });
      const core = accessCore({ '?state=approved': [claimed] }, { claimed });
      const runs = [];
      await agentOf(dir, core, runs).tick();
      const report = core.bodies.find((b) => 'signature' in b);
      expect(report.ok).toBe(false);
      expect(report.result).toContain('AGENT_ACCESS_SCOPE_DENIED');
      expect(runs).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('mints no app_token on a machine that is not a Coolify one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'handoff-'));
    try {
      const claimed = grantOf({ kind: 'app_token', scope: { apps: ['a'], operations: ['deploy'] } });
      const core = accessCore({ '?state=approved': [claimed] }, { claimed });
      const runs = [];
      await agentOf(dir, core, runs).tick();
      const report = core.bodies.find((b) => 'signature' in b);
      expect(report).toMatchObject({ ok: false });
      expect(report.result).toContain('AGENT_ACCESS_UNSUPPORTED');
      expect(runs).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('drops the role and deletes the file when the grant ended; refuses a handle it did not mint', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'handoff-'));
    try {
      const handle = 'forge_ro_0a1b2c3d';
      const file = join(dir, `${handle}.env`);
      writeFileSync(file, 'PGPASSWORD=x\n');
      const ended = grantOf({ handle });
      const core = accessCore({ '?drop=pending': [ended] });
      const runs = [];
      await agentOf(dir, core, runs).tick();
      expect(runs[0].stdin).toContain(`DROP ROLE IF EXISTS "${handle}"`);
      expect(() => statSync(file)).toThrow();
      expect(core.bodies.find((b) => !('signature' in b))).toMatchObject({ ok: true });

      const foreign = accessCore({ '?drop=pending': [grantOf({ handle: 'postgres' })] });
      const runs2 = [];
      await agentOf(dir, foreign, runs2).tick();
      expect(runs2).toHaveLength(0);
      expect(foreign.bodies.at(-1)).toMatchObject({ ok: false });
      expect(foreign.bodies.at(-1).result).toContain('AGENT_ACCESS_SCOPE_DENIED');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});


// ---- session lines: the agent claims, runs under its guards, and reports ----

/** A core with one pending session line; records the claim and the report. */
function fakeLineCore(line, order, { mode = 'immediate', claim = 200 } = {}) {
  const calls = [];
  const reports = [];
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path.includes('/servers/access-grants')) return new Response(JSON.stringify({ grants: [] }), { status: 200 });
    if (!path.includes('/servers/session-lines')) return new Response(JSON.stringify({ commands: [] }), { status: 200 });
    const sub = path.split('/servers/session-lines')[1];
    calls.push(`${init.method ?? 'GET'} ${sub}`);
    if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ lines: [line] }), { status: 200 });
    if (sub.endsWith('/claim')) {
      return claim === 200
        ? new Response(JSON.stringify({ line: { ...line, mode }, order, signature: 'cd'.repeat(32) }), { status: 200 })
        : new Response(JSON.stringify({ code: 'SERVER_SESSION_NOT_OPEN' }), { status: claim });
    }
    reports.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  return { fetch, calls, reports };
}
const LINE = { id: '33333333-3333-4333-8333-333333333333', sessionId: '44444444-4444-4444-8444-444444444444', server: 'cluster', environment: 'dev', kind: 'kubectl', state: 'pending', mode: 'immediate' };

describe('the agent runs the lines of a recorded session', () => {
  const k8sConfig = () => configOf({ cluster: { kind: 'k8s', environment: 'dev', kubeconfig: '/etc/k', namespace: 'default', targets: ['deployment/hub-api'] } });
  const k8sRun = (log) => async (file, args) => {
    log.push([file, ...args]);
    if (args.includes('json')) return { code: 0, stdout: JSON.stringify({ metadata: {}, spec: { selector: { matchLabels: { app: 'x' } } } }), stderr: '' };
    return { code: 0, stdout: 'hub-api 1/1 DB_PASSWORD=hunter2hunter2', stderr: '' };
  };

  it('claims a kubectl line, runs the classified argv, and reports its output scrubbed under the signature', async () => {
    const core = fakeLineCore(LINE, { kind: 'kubectl', argv: ['get', 'deployment/hub-api'] });
    const log = [];
    const agent = createAgent(k8sConfig(), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: k8sRun(log) });
    const done = await agent.tick();
    expect(done.at(-1)).toMatchObject({ id: LINE.id, ok: true, reported: true });
    expect(core.calls).toEqual(['GET ', `POST /${LINE.id}/claim`, `POST /${LINE.id}/report`]);
    expect(core.reports[0].signature).toBe('cd'.repeat(32));
    expect(core.reports[0].result).not.toContain('hunter2hunter2');
    expect(log.some((c) => c.includes('get') && c.includes('deployment/hub-api'))).toBe(true);
  });

  it('refuses a kubectl line on an object the machine did not declare, naming the rule, and runs nothing', async () => {
    const core = fakeLineCore(LINE, { kind: 'kubectl', argv: ['get', 'deployment/catalog-api'] });
    const log = [];
    const agent = createAgent(k8sConfig(), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: k8sRun(log) });
    const done = await agent.tick();
    expect(done.at(-1)).toMatchObject({ ok: false, reported: true });
    expect(core.reports[0]).toMatchObject({ ok: false });
    expect(core.reports[0].result).toContain('AGENT_TARGET_NOT_ALLOWED');
    expect(log).toEqual([]);
  });

  it('refuses an owner-approval act on a line that did not come from an approved (root) session', async () => {
    const core = fakeLineCore(LINE, { kind: 'kubectl', argv: ['delete', 'deployment/hub-api'] }, { mode: 'immediate' });
    const agent = createAgent(k8sConfig(), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: k8sRun([]) });
    await agent.tick();
    expect(core.reports[0].result).toContain('AGENT_OWNER_APPROVAL_REQUIRED');
  });

  it('runs the same delete once core marks the line approved', async () => {
    const core = fakeLineCore(LINE, { kind: 'kubectl', argv: ['delete', 'deployment/hub-api'] }, { mode: 'approved' });
    const log = [];
    const agent = createAgent(k8sConfig(), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: k8sRun(log) });
    await agent.tick();
    expect(core.reports[0].ok).toBe(true);
    expect(log.some((c) => c.includes('delete'))).toBe(true);
  });

  it('runs nothing when core refuses the claim (a revoke cut the session), and reports nothing', async () => {
    const core = fakeLineCore(LINE, { kind: 'kubectl', argv: ['get', 'deployment/hub-api'] }, { claim: 409 });
    const log = [];
    const agent = createAgent(k8sConfig(), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: k8sRun(log) });
    const done = await agent.tick();
    expect(done.at(-1).skipped).toContain('SERVER_SESSION_NOT_OPEN');
    expect(core.reports).toEqual([]);
    expect(log).toEqual([]);
  });

  it('leaves a line of a machine it does not hold, without claiming it', async () => {
    const core = fakeLineCore({ ...LINE, server: 'elsewhere' }, { kind: 'kubectl', argv: ['get', 'deployment/hub-api'] });
    const agent = createAgent(k8sConfig(), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: k8sRun([]) });
    expect((await agent.tick()).at(-1).skipped).toContain('not held');
    expect(core.calls).toEqual(['GET ']);
  });

  it('runs a docker exec line through the executor and refuses a kubectl line on a docker machine by name', async () => {
    const exec = fakeLineCore({ ...LINE, server: 'hub-dev', kind: 'exec' }, { kind: 'exec', target: 'hub-api', command: ['ls', '/app'] });
    const log = [];
    const run = async (file, args) => {
      log.push([file, ...args]);
      return { code: 0, stdout: 'a b', stderr: '' };
    };
    await createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: exec.fetch, run }).tick();
    expect(exec.reports[0]).toMatchObject({ ok: true });
    expect(log.some((c) => c.includes('exec') && c.includes('hub-api') && c.includes('ls'))).toBe(true);

    const wrong = fakeLineCore({ ...LINE, server: 'hub-dev' }, { kind: 'kubectl', argv: ['get', 'deployment/hub-api'] });
    await createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch: wrong.fetch, run }).tick();
    expect(wrong.reports[0].result).toContain('AGENT_SESSION_LINE_KIND');
  });
});

describe('a result report core did not take is sent again until it is (ISS-2158)', () => {
  it('retries a report refused by an unready core and a thrown fetch, with the same signed body, then settles', async () => {
    const core = fakeCore(cmd());
    let reportCalls = 0;
    const fetch = async (url, init = {}) => {
      if (new URL(url).pathname.endsWith('/report')) {
        reportCalls++;
        if (reportCalls === 1) return new Response(JSON.stringify({ code: 'NO_AVAILABLE_SERVER' }), { status: 503 });
        if (reportCalls === 2) throw new Error('connect ECONNREFUSED');
      }
      return core.fetch(url, init);
    };
    const waits = [];
    const agent = createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch, run: dockerRun([]), sleep: async (ms) => void waits.push(ms) });
    const done = await agent.tick();
    expect(done).toEqual([{ id: cmd().id, action: 'restart', ok: true, reported: true }]);
    expect(reportCalls).toBe(3);
    expect(waits).toHaveLength(2);
    expect(core.reports).toHaveLength(1);
    expect(core.reports[0].signature).toBe('ab'.repeat(32));
  });

  it('does not retry a report core refused by decision (a 409)', async () => {
    let reportCalls = 0;
    const core = fakeCore(cmd());
    const fetch = async (url, init = {}) => {
      if (new URL(url).pathname.endsWith('/report')) {
        reportCalls++;
        return new Response(JSON.stringify({ code: 'SERVER_COMMAND_NOT_RUNNING' }), { status: 409 });
      }
      return core.fetch(url, init);
    };
    const agent = createAgent(configOf({ 'hub-dev': server() }), { env: { T: 'tok-secret-value' }, fetch, run: dockerRun([]), sleep: async () => {} });
    expect((await agent.tick())[0].reported).toBe(false);
    expect(reportCalls).toBe(1);
  });
});

describe('an order on a workload of many containers ends by name, never claimed and silent (ISS-2280 c91)', () => {
  const target = 'deployment/catalog-lsm-worker-deploy-handle';
  const rke2 = server({ kind: 'k8s', environment: 'prod', mode: 'in_cluster', namespace: 'catalog', targets: [target] });
  const shards = ['shopify', 'bigcommerce', 'magento', 'dodgeprint'].flatMap((p) => ['catalog', 'design'].flatMap((t) => [0, 1, 2, 3, 4].map((i) => `handle-deploy-${p}-${t}-${i}`)));
  const image = 'registry.gitlab.com/sidcorp-it/canawan-api-reference:production';
  const deployHandle = JSON.stringify({
    metadata: { generation: 41 },
    spec: { replicas: 1, selector: { matchLabels: { app: 'catalog-lsm-worker-deploy-handle' } }, template: { spec: { containers: shards.map((s) => ({ name: s, image, command: ['php', 'artisan', 'queue:work', `--queue=${s}`, '--tries=3', '--timeout=900'] })) } } },
    status: { readyReplicas: 1 },
  });
  const pods = JSON.stringify({ items: [{ metadata: { name: 'catalog-lsm-worker-deploy-handle-7c9f-x2' }, status: { containerStatuses: shards.map((s) => ({ name: s, restartCount: 0, imageID: `${image}@sha256:${'c'.repeat(64)}` })) } }] });
  const cluster = async (_f, args) => {
    if (args.includes('pods')) return { code: 0, stdout: pods, stderr: '' };
    if (args.includes('json')) return { code: 0, stdout: deployHandle, stderr: '' };
    return { code: 0, stdout: 'ok', stderr: '' };
  };
  const env = { T: 'tok-secret-value', KUBERNETES_SERVICE_HOST: '10.43.0.1', KUBERNETES_SERVICE_PORT: '443' };

  /** core as it answered before ISS-2280: a before or after over 8192 characters refused the whole report, 422. */
  const sizeRefusingCore = (command) => {
    const core = fakeCore(command);
    const fetch = async (url, init = {}) => {
      if (new URL(url).pathname.endsWith('/report')) {
        const body = JSON.parse(init.body);
        const over = ['before', 'after'].find((k) => body[k] && JSON.stringify(body[k]).length > 8192);
        if (over) {
          core.reports.push({ refused: true, ...body });
          return new Response(JSON.stringify({ code: 'SERVER_COMMAND_PARAM_SHAPE', refusals: [{ code: 'SERVER_COMMAND_PARAM_SHAPE', path: `/${over}` }] }), { status: 422 });
        }
      }
      return core.fetch(url, init);
    };
    return { ...core, fetch };
  };

  it('a status order whose snapshot core refuses for size is reported again without it, naming the refusal', async () => {
    const core = sizeRefusingCore(cmd({ server: 'rke2-sidcorp', environment: 'prod', action: 'status', params: { target } }));
    const agent = createAgent(configOf({ 'rke2-sidcorp': rke2 }), { env, fetch: core.fetch, run: cluster, sleep: async () => {} });
    const done = await agent.tick();
    expect(done).toEqual([{ id: cmd().id, action: 'status', ok: true, reported: true }]);
    expect(core.reports[0].refused).toBe(true);
    const kept = core.reports[core.reports.length - 1];
    expect(kept).toMatchObject({ signature: 'ab'.repeat(32), ok: true, before: null, after: null });
    expect(kept.result).toContain(`${target}: 1/1 ready, 0 restarts`);
    expect(kept.result).toContain('AGENT_REPORT_REFUSED');
    expect(kept.result).toContain('SERVER_COMMAND_PARAM_SHAPE');
  });

  it('a restart that ran is reported as it ran, its before and after dropped, never left to the claim lease', async () => {
    const core = sizeRefusingCore(cmd({ server: 'rke2-sidcorp', environment: 'prod', action: 'restart', mode: 'approved', params: { target } }));
    const agent = createAgent(configOf({ 'rke2-sidcorp': rke2 }), { env, fetch: core.fetch, run: cluster, sleep: async () => {} });
    expect((await agent.tick())[0]).toMatchObject({ ok: true, reported: true });
    expect(core.reports.at(-1).result).toMatch(/^deployment\/catalog-lsm-worker-deploy-handle restarted; rollout complete/);
  });

  it('an order whose run never returns is reported failed by name at the order bound', async () => {
    const core = fakeCore(cmd({ server: 'rke2-sidcorp', environment: 'prod', action: 'status', params: { target } }));
    const agent = createAgent(configOf({ 'rke2-sidcorp': rke2 }), { env, fetch: core.fetch, run: () => new Promise(() => {}), orderBoundMs: 50 });
    expect((await agent.tick())[0]).toMatchObject({ ok: false, reported: true });
    expect(core.reports[0].result).toContain('AGENT_COMMAND_TIMEOUT: status on deployment/catalog-lsm-worker-deploy-handle did not finish');
  }, 5_000);

  it('a killed process ends its run even while a process it started still holds its output', async () => {
    const holder = "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 4000)'], { stdio: 'inherit' }); setTimeout(()=>{}, 4000)";
    const started = Date.now();
    const r = await runFile(process.execPath, ['-e', holder], { timeoutMs: 200, killGraceMs: 200 });
    expect(r.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_500);
    const dir = mkdtempSync(join(tmpdir(), 'infra-agent-'));
    try {
      const at = Date.now();
      const f = await runToFile(process.execPath, ['-e', holder], join(dir, 'o'), { timeoutMs: 200, killGraceMs: 200 });
      expect(f.timedOut).toBe(true);
      expect(Date.now() - at).toBeLessThan(2_500);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 10_000);
});
