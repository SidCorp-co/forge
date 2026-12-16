// The Coolify executor (ISS-1847, REQ-126 BC-5): named commands over Coolify's REST API for the
// applications the machine's operator listed. The API token is the host's, read from the environment
// variable its config names; it is never sent to core and never appears in what the agent reports.

import { AgentRefusal, paramsOf, targetAllowed, unsupported } from './params.mjs';
import { tailChars } from './scrub.mjs';

const A = { target: ['name', true] };

async function api(ctx, method, path, body) {
  const token = ctx.env[ctx.server.tokenEnv];
  if (!token) {
    throw new AgentRefusal(
      'AGENT_HOST_KEY_MISSING',
      `the environment variable ${ctx.server.tokenEnv} is not set on this agent's host, so ${ctx.server.name} cannot be reached`,
    );
  }
  const res = await ctx.fetch(`${ctx.server.url.replace(/\/$/, '')}/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new AgentRefusal('AGENT_COMMAND_FAILED', `coolify ${method} ${path} answered ${res.status}: ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

const appOf = (a) => ({ status: a.status ?? null, name: a.name ?? null, image: a.docker_registry_image_name ?? null, tag: a.docker_registry_image_tag ?? null });

export const coolifyActions = {
  async status(ctx) {
    const p = paramsOf('status', ctx.params, A);
    const s = appOf(await api(ctx, 'GET', `/applications/${targetAllowed(ctx.server, p.target)}`));
    return { ok: true, after: s, result: `${s.name}: ${s.status}` };
  },
  async logs(ctx) {
    const p = paramsOf('logs', ctx.params, { ...A, tail: ['tail', false] });
    targetAllowed(ctx.server, p.target);
    const out = await api(ctx, 'GET', `/applications/${p.target}/logs?lines=${p.tail ?? 100}`);
    return { ok: true, result: tailChars(String(out.logs ?? out.raw ?? '(no log lines)'), 3800) };
  },
  async set_env(ctx) {
    const p = paramsOf('set_env', ctx.params, { ...A, env: ['env', true] });
    targetAllowed(ctx.server, p.target);
    const had = await api(ctx, 'GET', `/applications/${p.target}/envs`);
    const names = (Array.isArray(had) ? had : []).map((e) => e.key);
    for (const [key, value] of Object.entries(p.env)) {
      await api(ctx, 'PATCH', `/applications/${p.target}/envs`, { key, value });
    }
    return {
      ok: true,
      before: { names },
      after: { names: [...new Set([...names, ...Object.keys(p.env)])] },
      result: `set ${Object.keys(p.env).length} variables on ${p.target}; they apply from the next restart`,
    };
  },
  async restart(ctx) {
    const p = paramsOf('restart', ctx.params, A);
    targetAllowed(ctx.server, p.target);
    const before = appOf(await api(ctx, 'GET', `/applications/${p.target}`));
    await api(ctx, 'POST', `/applications/${p.target}/restart`);
    return { ok: true, before, result: `restart of ${p.target} queued in coolify` };
  },
  async deploy(ctx) {
    const p = paramsOf('deploy', ctx.params, A);
    targetAllowed(ctx.server, p.target);
    const out = await api(ctx, 'GET', `/deploy?uuid=${encodeURIComponent(p.target)}&force=false`);
    return { ok: true, result: `deployment of ${p.target} queued: ${JSON.stringify(out).slice(0, 300)}` };
  },
  events: () => {
    throw unsupported('coolify', 'events');
  },
  metrics: () => {
    throw unsupported('coolify', 'metrics');
  },
  set_command: () => {
    throw unsupported('coolify', 'set_command');
  },
  backup_db: () => {
    throw unsupported('coolify', 'backup_db');
  },
  rollback: () => {
    throw unsupported('coolify', 'rollback');
  },
};
