// The docker executor (ISS-1847, REQ-126 BC-4, BC-5, BC-9): named commands against the containers
// the machine's operator listed. Each is one `docker` argv built from checked parameters.

import { backupDb } from './backup.mjs';
import { childEnv } from './exec.mjs';
import { AgentRefusal, paramsOf, targetAllowed, unsupported } from './params.mjs';
import { tailChars } from './scrub.mjs';

const T = { target: ['name', true] };

function dockerOf(server) {
  const extra = {};
  if (server.host) extra.DOCKER_HOST = server.host;
  if (server.context) extra.DOCKER_CONTEXT = server.context;
  return { file: 'docker', env: childEnv(extra) };
}

async function docker(ctx, args, opts = {}) {
  const d = dockerOf(ctx.server);
  return ctx.run(d.file, args, { env: d.env, ...opts });
}

async function inspect(ctx, target) {
  const r = await docker(ctx, ['inspect', '--type', 'container', target]);
  if (r.code !== 0) {
    throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `docker could not inspect ${target}: ${r.stderr.trim()}`);
  }
  const [c] = JSON.parse(r.stdout);
  return {
    state: c.State?.Status ?? 'unknown',
    running: c.State?.Running === true,
    restarts: c.RestartCount ?? 0,
    startedAt: c.State?.StartedAt ?? null,
    health: c.State?.Health?.Status ?? null,
    image: c.Config?.Image ?? null,
    imageId: (c.Image ?? '').slice(0, 19),
  };
}

const text = (r, what) => {
  if (r.code !== 0) throw new AgentRefusal('AGENT_COMMAND_FAILED', `${what} exited ${r.code}: ${r.stderr.trim()}`);
  return r.stdout.trim() || r.stderr.trim() || '(no output)';
};

export const dockerActions = {
  async status(ctx) {
    const p = paramsOf('status', ctx.params, T);
    const s = await inspect(ctx, targetAllowed(ctx.server, p.target));
    return { ok: true, after: s, result: `${p.target}: ${s.state}, ${s.restarts} restarts, image ${s.image}` };
  },
  async logs(ctx) {
    const p = paramsOf('logs', ctx.params, { ...T, tail: ['tail', false], since: ['since', false] });
    targetAllowed(ctx.server, p.target);
    const args = ['logs', '--tail', String(p.tail ?? 100), ...(p.since ? ['--since', p.since] : []), p.target];
    const r = await docker(ctx, args);
    return { ok: true, result: tailChars(`${r.stdout}${r.stderr}`.trim() || '(no log lines)', 3800) };
  },
  async events(ctx) {
    const p = paramsOf('events', ctx.params, { ...T, since: ['since', false] });
    targetAllowed(ctx.server, p.target);
    const until = String(Math.floor(ctx.now().getTime() / 1000));
    const r = await docker(ctx, [
      'events', '--since', p.since ?? '1h', '--until', until, '--filter', `container=${p.target}`,
      '--format', '{{.Time}} {{.Action}} {{.Actor.Attributes.name}}',
    ]);
    return { ok: true, result: tailChars(text(r, 'docker events'), 3800) };
  },
  async metrics(ctx) {
    const p = paramsOf('metrics', ctx.params, T);
    targetAllowed(ctx.server, p.target);
    const r = await docker(ctx, [
      'stats', '--no-stream', '--format', '{{.Name}} cpu {{.CPUPerc}} mem {{.MemUsage}} pids {{.PIDs}}', p.target,
    ]);
    return { ok: true, result: text(r, 'docker stats') };
  },
  async restart(ctx) {
    const p = paramsOf('restart', ctx.params, T);
    targetAllowed(ctx.server, p.target);
    const before = await inspect(ctx, p.target);
    const r = await docker(ctx, ['restart', '--time', '10', p.target], { timeoutMs: 90_000 });
    if (r.code !== 0) {
      return { ok: false, before, result: `docker restart ${p.target} exited ${r.code}: ${r.stderr.trim()}` };
    }
    const after = await inspect(ctx, p.target);
    return {
      ok: after.running,
      before,
      after,
      result: after.running
        ? `${p.target} restarted: started ${before.startedAt} -> ${after.startedAt}`
        : `${p.target} did not come back running (${after.state})`,
    };
  },
  backup_db: (ctx) =>
    backupDb(ctx, {
      exec: { ...dockerOf(ctx.server), args: ['exec', targetOf(ctx)] },
      execStdin: { ...dockerOf(ctx.server), args: ['exec', '-i', targetOf(ctx)] },
    }),
  set_env: () => {
    throw unsupported('docker', 'set_env');
  },
  set_command: () => {
    throw unsupported('docker', 'set_command');
  },
  deploy: () => {
    throw unsupported('docker', 'deploy');
  },
  rollback: () => {
    throw unsupported('docker', 'rollback');
  },
};

function targetOf(ctx) {
  return paramsOf('backup_db', ctx.params, { target: ['name', true], db: ['name', true], user: ['name', false] })
    .target;
}
