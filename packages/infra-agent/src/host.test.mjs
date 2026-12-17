// @direct-test-of packages/infra-agent/src/host.mjs
// @direct-test-of packages/infra-agent/src/params.mjs
// @direct-test-of packages/infra-agent/src/config.mjs
// ISS-1847 (REQ-126 BC-4, BC-5, BC-8): a host machine runs status, logs and restart of a named systemd
// unit or docker container, only from the targets its operator listed, as an argv (quoted for the
// remote shell over ssh), and what it says is scrubbed like every other executor's output.

import { describe, expect, it } from 'vitest';
import { createAgent } from './agent.mjs';
import { parseConfig } from './config.mjs';
import { hostActions } from './host.mjs';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const SSH = { mode: 'ssh', address: 'sidcorpserver04', login: 'forge-ops', keyFile: '/etc/forge-infra/s04.key', sudo: true };

const showOut = (state, started) =>
  `ActiveState=${state}\nSubState=${state === 'active' ? 'running' : 'dead'}\nNRestarts=0\nActiveEnterTimestamp=${started}\nMainPID=42\nResult=success\n`;

/** A `run` that records each process and answers systemctl, journalctl and docker like a host would. */
function fakeRun(seen, { state = ['active', 'active'], logs = 'line one\n' } = {}) {
  let shows = 0;
  return async (file, args) => {
    seen.push([file, ...args]);
    const line = file === 'ssh' ? args[args.length - 1] : [file, ...args].join(' ');
    if (line.includes('systemctl') && line.includes('show')) return { code: 0, stdout: showOut(state[Math.min(shows++, state.length - 1)], `t${shows}`), stderr: '' };
    if (line.includes('journalctl')) return { code: 0, stdout: logs, stderr: '' };
    if (line.includes('inspect')) {
      return { code: 0, stdout: JSON.stringify([{ State: { Status: 'running', Running: true, StartedAt: 'd1' }, RestartCount: 0, Image: 'sha256:abc', Config: { Image: 'hub:1' } }]), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
}

const ctxOf = (over, run, params) => ({
  server: { name: 'sidcorpserver04', kind: 'host', environment: 'prod', targets: ['nginx.service', 'docker:hub-api'], exec: SSH, ...over },
  env: {},
  params,
  run,
  now: () => new Date(),
});

describe('a host machine runs named commands on its listed units and containers', () => {
  it('reads a unit’s status over ssh as one quoted argv, never a shell line', async () => {
    const seen = [];
    const out = await hostActions.status(ctxOf({}, fakeRun(seen), { target: 'nginx.service' }));
    expect(out.ok).toBe(true);
    expect(out.after).toMatchObject({ state: 'active', subState: 'running', running: true });
    const [file, ...args] = seen[0];
    expect(file).toBe('ssh');
    expect(args).toEqual(expect.arrayContaining(['-i', '/etc/forge-infra/s04.key', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-l', 'forge-ops', 'sidcorpserver04']));
    expect(args[args.length - 1]).toBe("'sudo' '-n' 'systemctl' 'show' 'nginx.service' '--property=ActiveState,SubState,NRestarts,ActiveEnterTimestamp,MainPID,Result' '--no-pager'");
  });

  it('runs locally without ssh where the agent is on the host', async () => {
    const seen = [];
    await hostActions.status(ctxOf({ exec: { mode: 'local' } }, fakeRun(seen), { target: 'nginx.service' }));
    expect(seen[0].slice(0, 2)).toEqual(['systemctl', 'show']);
  });

  it('reads a unit’s log tail and since', async () => {
    const seen = [];
    const out = await hostActions.logs(ctxOf({ exec: { mode: 'local' }, targets: ['nginx'] }, fakeRun(seen, { logs: 'a\nb\n' }), { target: 'nginx', tail: 20, since: '30m' }));
    expect(seen[0]).toEqual(['journalctl', '-u', 'nginx', '-n', '20', '--no-pager', '--since=-30m']);
    expect(out.result).toBe('a\nb');
  });

  it('restarts a unit and reports before and after', async () => {
    const seen = [];
    const out = await hostActions.restart(ctxOf({ exec: { mode: 'local' } }, fakeRun(seen, { state: ['active', 'active'] }), { target: 'nginx.service' }));
    expect(out).toMatchObject({ ok: true, before: { startedAt: 't1' }, after: { startedAt: 't2' } });
    expect(seen.map((s) => s.slice(0, 2).join(' '))).toEqual(['systemctl show', 'systemctl restart', 'systemctl show']);
  });

  it('reports a restart whose unit did not come back as failed', async () => {
    const out = await hostActions.restart(ctxOf({ exec: { mode: 'local' } }, fakeRun([], { state: ['active', 'failed'] }), { target: 'nginx.service' }));
    expect(out.ok).toBe(false);
    expect(out.result).toContain('did not come back active');
  });

  it('runs a docker: target through the docker executor over the host’s own transport', async () => {
    const seen = [];
    const out = await hostActions.status(ctxOf({}, fakeRun(seen), { target: 'docker:hub-api' }));
    expect(out.ok).toBe(true);
    expect(seen[0][0]).toBe('ssh');
    expect(seen[0][seen[0].length - 1]).toBe("'sudo' '-n' 'docker' 'inspect' '--type' 'container' 'hub-api'");
  });
});

describe('a host refuses by name what it was not configured to run', () => {
  const refused = async (run, ctx) => {
    const seen = [];
    await expect(run(ctxOf(ctx.over ?? {}, fakeRun(seen), ctx.params))).rejects.toThrow(ctx.code);
    expect(seen).toEqual([]);
  };

  it('a unit outside the listed targets, before any process starts', () =>
    refused(hostActions.restart, { params: { target: 'sshd.service' }, code: 'AGENT_TARGET_NOT_ALLOWED' }));

  it('a target shaped like a shell line or a flag', async () => {
    await refused(hostActions.status, { params: { target: 'nginx; rm -rf /' }, code: 'AGENT_PARAM_INVALID' });
    await refused(hostActions.status, { params: { target: '--now' }, code: 'AGENT_PARAM_INVALID' });
  });

  it('a parameter the action does not take', () =>
    refused(hostActions.status, { params: { target: 'nginx.service', tail: 5 }, code: 'AGENT_PARAM_UNKNOWN' }));

  it('an action a host has no executor for', () =>
    refused(hostActions.set_env, { params: { target: 'nginx.service' }, code: 'AGENT_ACTION_UNSUPPORTED' }));

  it('a host with no exec in its config', () =>
    refused(hostActions.status, { over: { exec: undefined }, params: { target: 'nginx.service' }, code: 'AGENT_HOST_EXEC_NOT_CONFIGURED' }));
});

describe('what a host says is scrubbed before it leaves (BC-8)', () => {
  it('drops a credential out of a unit’s log in the reported result', async () => {
    const config = parseConfig({
      coreUrl: 'https://core.test',
      projects: [{ id: PROJECT, tokenEnv: 'T', servers: { sidcorpserver04: { kind: 'host', environment: 'dev', targets: ['nginx.service'], exec: { mode: 'local' } } } }],
    });
    const command = { id: '22222222-2222-4222-8222-222222222222', server: 'sidcorpserver04', environment: 'dev', action: 'logs', params: { target: 'nginx.service' } };
    const reports = [];
    const fetch = async (url, init = {}) => {
      const path = new URL(url).pathname;
      if (path.includes('/servers/access-grants')) return new Response(JSON.stringify({ grants: [] }), { status: 200 });
      if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ commands: [command] }), { status: 200 });
      if (path.endsWith('/claim')) return new Response(JSON.stringify({ ok: true, command, signature: 'ab'.repeat(32) }), { status: 200 });
      reports.push(JSON.parse(init.body));
      return new Response('{}', { status: 200 });
    };
    const run = async () => ({ code: 0, stdout: 'started\nDB_PASSWORD=hunter2hunter2\nAuthorization: Bearer abcdefghijklmnop\n', stderr: '' });
    await createAgent(config, { env: { T: 'tok' }, fetch, run }).tick();
    expect(reports[0].ok).toBe(true);
    expect(reports[0].result).toContain('started');
    expect(reports[0].result).not.toMatch(/hunter2|abcdefghijklmnop/);
  });
});

describe('a host’s config is checked when it is read', () => {
  const one = (server) => () => parseConfig({ coreUrl: 'https://core.test', projects: [{ id: PROJECT, tokenEnv: 'T', servers: { h: server } }] });
  const base = { kind: 'host', environment: 'prod', targets: ['nginx.service'] };

  it('takes local and ssh', () => {
    expect(one({ ...base, exec: { mode: 'local' } })).not.toThrow();
    expect(one({ ...base, exec: SSH })).not.toThrow();
  });
  it('refuses a root login, a relative key path, an unknown mode and exec on another kind', () => {
    expect(one({ ...base, exec: { ...SSH, login: 'root' } })).toThrow('exec.login');
    expect(one({ ...base, exec: { ...SSH, keyFile: 'key' } })).toThrow('exec.keyFile');
    expect(one({ ...base, exec: { mode: 'shell' } })).toThrow('exec.mode');
    expect(one({ ...base, kind: 'docker', exec: { mode: 'local' } })).toThrow('only a host machine');
  });
});

describe('a host order with no target takes the service’s own single target (ISS-1847 c4)', () => {
  it('runs status on the one target the service holds', async () => {
    const seen = [];
    const out = await hostActions.status(ctxOf({ targets: ['systemd:stalwart-mail'], service: 'sidcorp-mail', exec: { mode: 'local' } }, fakeRun(seen), {}));
    expect(out.ok).toBe(true);
    expect(seen[0]).toEqual(expect.arrayContaining(['show', 'stalwart-mail']));
  });

  it('refuses a service of several targets, naming them', async () => {
    await expect(hostActions.status(ctxOf({ service: 'two' }, fakeRun([]), {}))).rejects.toThrow(/AGENT_PARAM_INVALID.*nginx\.service, docker:hub-api/);
  });

  it('still refuses a target outside the service’s list', async () => {
    await expect(hostActions.status(ctxOf({ targets: ['systemd:a'] }, fakeRun([]), { target: 'systemd:b' }))).rejects.toThrow(/AGENT_TARGET_NOT_ALLOWED/);
  });
});
