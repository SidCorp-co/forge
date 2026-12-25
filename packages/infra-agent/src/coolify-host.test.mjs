// @direct-test-of packages/infra-agent/src/coolify.mjs
// @direct-test-of packages/infra-agent/src/config.mjs

import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.mjs';
import { assertDeclaredPath, coolifyActions } from './coolify.mjs';

const MINE = 'mine1234abcd5678efgh9012';
const OTHER = 'other123abcd5678efgh9012';
const PROJECT = '11111111-1111-4111-8111-111111111111';

const machine = (over = {}) => ({
  name: 'sso', kind: 'coolify', environment: 'prod', targets: [MINE], url: 'https://coolify.test', tokenEnv: 'COOLIFY_TOKEN_SSO',
  shell: { dockerHost: 'unix:///var/run/docker.sock' }, ...over,
});

const execOf = (calls) => calls.run.find((c) => c[1][0] === 'exec');

function ctxOf({ server = machine(), params, ps = '', code = 0 } = {}) {
  const calls = { fetch: [], run: [] };
  return {
    calls,
    ctx: {
      server, params, env: { COOLIFY_TOKEN_SSO: 'team-token-value' },
      fetch: async (url, init) => { calls.fetch.push([url, init.method, init.headers.authorization]); return new Response(JSON.stringify({ status: 'running', name: 'sso' }), { status: 200 }); },
      run: async (file, args, opts) => { calls.run.push([file, args, opts?.env?.DOCKER_HOST]); return args[0] === 'ps' ? { code: 0, stdout: ps, stderr: '' } : { code, stdout: 'uid=0', stderr: '' }; },
      now: () => new Date(),
    },
  };
}

describe('the Coolify host reaches only the applications it declares', () => {
  it('serves a declared application with the team token', async () => {
    const { ctx, calls } = ctxOf({ params: { target: MINE } });
    expect((await coolifyActions.status(ctx)).ok).toBe(true);
    expect(calls.fetch[0][0]).toBe(`https://coolify.test/api/v1/applications/${MINE}`);
  });

  for (const action of ['status', 'logs', 'restart', 'deploy']) {
    it(`${action} of another project's application is refused by name before any call`, async () => {
      const { ctx, calls } = ctxOf({ params: { target: OTHER }, server: machine({ targets: [MINE] }) });
      await expect(coolifyActions[action](ctx)).rejects.toThrow(/AGENT_TARGET_NOT_ALLOWED/);
      expect(calls.fetch).toEqual([]);
    });
  }

  it('the call path itself is filtered: another application, a list and a teams path are refused by name', () => {
    const server = machine();
    expect(assertDeclaredPath(server, `/applications/${MINE}/logs?lines=5`)).toBe(MINE);
    expect(assertDeclaredPath(server, `/deploy?uuid=${MINE}&force=false`)).toBe(MINE);
    expect(() => assertDeclaredPath(server, `/applications/${OTHER}/restart`)).toThrow(/AGENT_COOLIFY_APP_NOT_DECLARED.*other123/);
    expect(() => assertDeclaredPath(server, `/deploy?uuid=${OTHER}&force=false`)).toThrow(/AGENT_COOLIFY_APP_NOT_DECLARED/);
    expect(() => assertDeclaredPath(server, '/applications')).toThrow(/AGENT_COOLIFY_CALL_UNSCOPED/);
    expect(() => assertDeclaredPath(server, '/teams')).toThrow(/AGENT_COOLIFY_CALL_UNSCOPED/);
    expect(() => assertDeclaredPath(server, `/deploy?uuid=${MINE},${OTHER}&force=false`)).toThrow(/AGENT_COOLIFY_APP_NOT_DECLARED/);
  });

  it('a service on a shared host narrows the list to its own applications', () => {
    expect(() => assertDeclaredPath({ ...machine(), targets: [MINE], service: 'sso-main' }, `/applications/${OTHER}`)).toThrow(/service sso-main/);
  });
});

describe('shell is docker exec into the declared application’s own containers', () => {
  const PS = `${MINE}-173000000001\n${MINE}-173000000002\n${OTHER}-173000000009\n${MINE}x-1\nsidecar-${MINE}\n`;
  // Real Coolify v4 names on a host: a nixpacks/dockerfile app, and a compose app's two services.
  const REAL = [
    `${MINE}-20261215T095954\t`,
    `admin-ui-${MINE}-20261216T161342\tadmin-ui`,
    `agent-${MINE}-20261216T161343\tagent`,
  ].join('\n');
  const NOT_MINE = [
    `${OTHER}-20261215T095954`,
    `admin-ui-${OTHER}-20261216T161342`,
    `sidecar-${MINE}`,
    `x${MINE}-20261215T095954`,
    `${MINE}x-20261215T095954`,
    `admin-ui-${MINE}x-20261216T161342`,
    `20261215T095954`,
    `admin-ui-20261216T161342`,
  ].map((l) => `${l}\t`).join('\n');

  it('finds a container with a custom name by its coolify.name label, and only when the label is exactly the uuid', async () => {
    const byLabel = (rows) => {
      const { ctx, calls } = ctxOf({ params: { target: MINE, command: ['id'] } });
      ctx.run = async (file, args, opts) => {
        calls.run.push([file, args, opts?.env?.DOCKER_HOST]);
        if (args[0] !== 'ps') return { code: 0, stdout: 'uid=0', stderr: '' };
        return { code: 0, stdout: args[2] === `label=coolify.name=${MINE}` ? rows : '', stderr: '' };
      };
      return { ctx, calls };
    };
    const mine = byLabel(`gwork-anhome-stg-bot\t\t${MINE}\n`);
    await coolifyActions.exec(mine.ctx);
    expect(execOf(mine.calls)[1]).toEqual(['exec', 'gwork-anhome-stg-bot', 'id']);
    const other = byLabel(`gwork-anhome-stg-bot\t\t${OTHER}\ngwork-anhome-stg-bot\t\t${MINE}x\n`);
    await expect(coolifyActions.exec(other.ctx)).rejects.toThrow(/AGENT_NO_OWNED_POD/);
    const substring = ctxOf({ params: { target: MINE, command: ['id'] }, ps: `${MINE}x-1\t\t\nsidecar-${MINE}\t\t\n` });
    await expect(coolifyActions.exec(substring.ctx)).rejects.toThrow(/AGENT_NO_OWNED_POD/);
  });

  it('finds the real Coolify v4 container names, and picks a compose service by its label, not by index alone', async () => {
    const plain = ctxOf({ params: { target: MINE, command: ['id'] }, ps: `${NOT_MINE}\n${REAL}\n` });
    await coolifyActions.exec(plain.ctx);
    expect(execOf(plain.calls)[1][1]).toBe(`admin-ui-${MINE}-20261216T161342`);
    const agent = ctxOf({ params: { target: MINE, command: ['id'], composeService: 'agent' }, ps: `${REAL}\n` });
    await coolifyActions.exec(agent.ctx);
    expect(execOf(agent.calls)[1][1]).toBe(`agent-${MINE}-20261216T161343`);
    expect(agent.calls.run[0][1]).toContain('label=coolify.type=application');
    const none = ctxOf({ params: { target: MINE, command: ['id'], composeService: 'db' }, ps: `${REAL}\n` });
    await expect(coolifyActions.exec(none.ctx)).rejects.toThrow(/AGENT_NO_OWNED_POD.*compose service db/);
  });

  it('another uuid, the uuid as a suffix or inside a longer token, and a bare timestamp are all refused', async () => {
    const { ctx } = ctxOf({ params: { target: MINE, command: ['id'] }, ps: `${NOT_MINE}\n` });
    await expect(coolifyActions.exec(ctx)).rejects.toThrow(/AGENT_NO_OWNED_POD.*has 0 running/);
  });

  it('runs in the first container named for the application, on the host socket, never one the caller names', async () => {
    const { ctx, calls } = ctxOf({ params: { target: MINE, command: ['id'] }, ps: PS });
    const r = await coolifyActions.exec(ctx);
    expect(r.ok).toBe(true);
    expect(execOf(calls)).toEqual(['docker', ['exec', `${MINE}-173000000001`, 'id'], 'unix:///var/run/docker.sock']);
    expect(calls.run[0][1].slice(0, 3)).toEqual(['ps', '--filter', `name=${MINE}`]);
  });

  it('an index past the application’s containers is refused; a container name from the caller is an unknown parameter', async () => {
    const past = ctxOf({ params: { target: MINE, command: ['id'], index: 2 }, ps: PS });
    await expect(coolifyActions.exec(past.ctx)).rejects.toThrow(/AGENT_NO_OWNED_POD/);
    const named = ctxOf({ params: { target: MINE, command: ['id'], container: OTHER }, ps: PS });
    await expect(coolifyActions.exec(named.ctx)).rejects.toThrow(/AGENT_PARAM_UNKNOWN/);
    expect(named.calls.run).toEqual([]);
  });

  it('another project’s application is refused before docker is asked', async () => {
    const { ctx, calls } = ctxOf({ params: { target: OTHER, command: ['id'] }, ps: PS });
    await expect(coolifyActions.exec(ctx)).rejects.toThrow(/AGENT_TARGET_NOT_ALLOWED/);
    expect(calls.run).toEqual([]);
  });

  it('a Coolify machine with no shell config has no exec', async () => {
    const { ctx } = ctxOf({ server: machine({ shell: undefined }), params: { target: MINE, command: ['id'] } });
    await expect(coolifyActions.exec(ctx)).rejects.toThrow(/AGENT_ACTION_UNSUPPORTED/);
  });
});

describe('the host config names the token, never holds it', () => {
  const cfg = (server) => parseConfig({ coreUrl: 'https://core.test', projects: [{ id: PROJECT, tokenEnv: 'T', servers: { sso: server } }] });
  const ok = { kind: 'coolify', environment: 'prod', targets: [MINE], url: 'https://c.test', tokenEnv: 'COOLIFY_TOKEN_SSO', shell: {} };

  it('accepts an env-var name; refuses a token value, a token key and a container name as target', () => {
    expect(cfg(ok).projects[0].servers.sso.shell).toEqual({});
    expect(() => cfg({ ...ok, tokenEnv: '1|abcDEF-realtokenvalue' })).toThrow(/NAME of an environment variable/);
    expect(() => cfg({ ...ok, token: 'x' })).toThrow(/holds a secret value/);
    expect(() => cfg({ ...ok, targets: ['sso-api'] })).toThrow(/application uuids/);
    expect(() => cfg({ ...ok, shell: { dockerHost: 'x' } })).toThrow(/dockerHost/);
    expect(() => cfg({ ...ok, kind: 'docker', shell: {} })).toThrow(/only a coolify machine/);
  });
});

describe('a Coolify restart reports what the application read before and after (ISS-2044)', () => {
  const DEPLOYMENT = 'dep1';
  // a double whose container is replaced only when the queued deployment finishes, `ends` polls after the restart
  function restarting({ states = ['in_progress', 'finished'], shell = {}, named = true } = {}) {
    const seen = { polls: 0, slept: 0 };
    const done = () => seen.polls >= states.length && states.at(-1) === 'finished';
    const ctx = {
      server: { name: 'sso', kind: 'coolify', environment: 'prod', targets: [MINE], url: 'https://coolify.test', tokenEnv: 'CT', ...(shell ? { shell } : {}) },
      params: { target: MINE }, mode: 'auto', env: { CT: 'tok' },
      sleep: async () => { seen.slept += 1; },
      fetch: async (url, init) => {
        const path = url.replace('https://coolify.test/api/v1', '');
        if (init.method === 'POST') return new Response(JSON.stringify({ message: 'Restart request queued.', ...(named ? { deployment_uuid: DEPLOYMENT } : {}) }), { status: 200 });
        if (path.startsWith('/deployments/')) {
          const status = states[Math.min(seen.polls, states.length - 1)];
          seen.polls += 1;
          if (status === 500) return new Response('no', { status: 500 });
          return new Response(JSON.stringify({ count: 2, deployments: [{ deployment_uuid: 'older', status: 'failed' }, { deployment_uuid: DEPLOYMENT, status }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ status: 'running:healthy', name: 'sso', docker_registry_image_name: 'reg/sso', docker_registry_image_tag: 'v1' }), { status: 200 });
      },
      run: async (_file, args) =>
        args[0] === 'ps'
          ? { code: 0, stdout: `${MINE}-20261222T131303\t`, stderr: '' }
          : { code: 0, stdout: `sha256:aaa\t2026-12-2${done() ? 3 : 2}T00:00:00Z\n`, stderr: '' },
    };
    return { ctx, seen };
  }

  it('waits for the deployment the restart was queued as, then reads the state again', async () => {
    const { ctx, seen } = restarting();
    const r = await coolifyActions.restart(ctx);
    const state = { status: 'running:healthy', name: 'sso', image: 'reg/sso', tag: 'v1', imageId: 'sha256:aaa' };
    expect(r).toEqual({ ok: true, before: { ...state, startedAt: '2026-12-22T00:00:00Z' }, after: { ...state, startedAt: '2026-12-23T00:00:00Z' }, result: `${MINE} restarted: running:healthy -> running:healthy` });
    expect(seen.slept).toBe(1);
  });

  it('without a host docker reads the state Coolify holds, before and after', async () => {
    const r = await coolifyActions.restart(restarting({ shell: null }).ctx);
    expect(r.ok).toBe(true);
    expect(r.after).toEqual({ status: 'running:healthy', name: 'sso', image: 'reg/sso', tag: 'v1' });
    expect(r.before).toEqual(r.after);
  });

  it('never calls a restart done that Coolify failed, did not finish, did not name, or could not be read; the before is kept', async () => {
    for (const [over, code] of [
      [{ states: ['failed'] }, /^AGENT_RESTART_FAILED: .* failed$/],
      [{ states: ['in_progress'] }, /^AGENT_RESTART_UNCONFIRMED: .* in_progress after 120 seconds/],
      [{ named: false }, /^AGENT_RESTART_UNCONFIRMED: .* named no deployment/],
      [{ states: [500] }, /^AGENT_RESTART_UNCONFIRMED: .* answered 500/],
    ]) {
      const r = await coolifyActions.restart(restarting(over).ctx);
      expect(r.ok, String(code)).toBe(false);
      expect(r.result).toMatch(code);
      expect(r.before.status).toBe('running:healthy');
    }
  });
});
