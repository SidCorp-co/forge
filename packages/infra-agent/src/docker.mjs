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

/** The image a container runs, whole id and the reference it was started from; read before anything replaces it. */
async function imageOf(ctx, target) {
  const r = await docker(ctx, ['inspect', '--type', 'container', target]);
  if (r.code !== 0) {
    throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `docker could not inspect ${target}: ${r.stderr.trim()}`);
  }
  const [c] = JSON.parse(r.stdout);
  return { id: c.Image ?? '', ref: c.Config?.Image ?? '' };
}

/** The tag a deploy keeps the image it replaces under, so a rollback has something to run (BC-9). */
const retainedTag = (project, service) =>
  `forge-retained/${`${project}-${service}`.toLowerCase().replace(/[^a-z0-9_.-]/g, '-')}:previous`;

const text = (r, what) => {
  if (r.code !== 0) throw new AgentRefusal('AGENT_COMMAND_FAILED', `${what} exited ${r.code}: ${r.stderr.trim()}`);
  return r.stdout.trim() || r.stderr.trim() || '(no output)';
};

const dockerActionsRaw = {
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
  // pull and up of the compose service the container belongs to; only a machine scoped by compose
  // project or label takes it, and the compose files come from the container's own labels.
  async deploy(ctx) {
    const p = paramsOf('deploy', ctx.params, T);
    if (!ctx.server.scope) throw unsupported('docker', 'deploy');
    targetAllowed(ctx.server, p.target);
    const labels = await scopedLabels(ctx, p.target);
    const project = labels['com.docker.compose.project'];
    const service = labels['com.docker.compose.service'];
    const dir = labels['com.docker.compose.project.working_dir'];
    const files = (labels['com.docker.compose.project.config_files'] ?? '').split(',').filter(Boolean);
    if (!project || !service || !dir) {
      throw new AgentRefusal('AGENT_TARGET_NOT_COMPOSE', `${p.target} carries no compose labels, so there is no compose service to pull and bring up`);
    }
    const compose = ['compose', '-p', project, '--project-directory', dir, ...files.flatMap((f) => ['-f', f])];
    const before = await inspect(ctx, p.target);
    const held = await imageOf(ctx, p.target);
    const keep = await docker(ctx, ['tag', held.id, retainedTag(project, service)]);
    if (keep.code !== 0) {
      return { ok: false, before, result: `docker could not keep ${before.imageId} as the rollback image (exit ${keep.code}: ${keep.stderr.trim()}), so nothing was pulled` };
    }
    const pull = await docker(ctx, [...compose, 'pull', service], { timeoutMs: 300_000 });
    if (pull.code !== 0) return { ok: false, before, result: `docker compose pull ${service} exited ${pull.code}: ${pull.stderr.trim()}` };
    const up = await docker(ctx, [...compose, 'up', '-d', '--no-deps', service], { timeoutMs: 300_000 });
    if (up.code !== 0) return { ok: false, before, result: `docker compose up ${service} exited ${up.code}: ${up.stderr.trim()}` };
    const after = await inspect(ctx, p.target);
    return { ok: after.running, before, after, result: `${service} of compose project ${project} pulled and brought up: image ${before.imageId} -> ${after.imageId}` };
  },
  async exec(ctx) {
    const p = paramsOf('exec', ctx.params, { ...T, command: ['argv', true] });
    targetAllowed(ctx.server, p.target);
    const r = await docker(ctx, ['exec', p.target, ...p.command], { timeoutMs: 120_000 });
    const out = tailChars(`${r.stdout}${r.stderr}`.trim() || '(no output)', 3800);
    return { ok: r.code === 0 && !r.timedOut, result: r.code === 0 ? out : `exec in ${p.target} exited ${r.code}${r.timedOut ? ' (timed out)' : ''}: ${out}` };
  },
  // brings the compose service back to the image the last deploy retained: the retained image is
  // tagged back as the reference the container was started from and compose is told not to pull.
  async rollback(ctx) {
    const p = paramsOf('rollback', ctx.params, T);
    if (!ctx.server.scope) throw unsupported('docker', 'rollback');
    targetAllowed(ctx.server, p.target);
    const labels = await scopedLabels(ctx, p.target);
    const project = labels['com.docker.compose.project'];
    const service = labels['com.docker.compose.service'];
    const dir = labels['com.docker.compose.project.working_dir'];
    const files = (labels['com.docker.compose.project.config_files'] ?? '').split(',').filter(Boolean);
    if (!project || !service || !dir) {
      throw new AgentRefusal('AGENT_TARGET_NOT_COMPOSE', `${p.target} carries no compose labels, so there is no compose service to roll back`);
    }
    const tag = retainedTag(project, service);
    const kept = await docker(ctx, ['image', 'inspect', '--format', '{{.Id}}', tag]);
    if (kept.code !== 0 || !kept.stdout.trim()) {
      throw new AgentRefusal('AGENT_NO_RETAINED_IMAGE', `no image is retained for compose service ${service} of ${project} on ${ctx.server.name}: a deploy through this agent keeps the image it replaces, and none has run here, so there is nothing to roll back to`);
    }
    const retainedId = kept.stdout.trim();
    const held = await imageOf(ctx, p.target);
    if (retainedId === held.id) {
      throw new AgentRefusal('AGENT_NOTHING_TO_ROLL_BACK', `${p.target} already runs the retained image ${retainedId.slice(0, 19)}`);
    }
    const before = await inspect(ctx, p.target);
    const compose = ['compose', '-p', project, '--project-directory', dir, ...files.flatMap((f) => ['-f', f])];
    const back = await docker(ctx, ['tag', retainedId, held.ref]);
    if (back.code !== 0) return { ok: false, before, result: `docker tag of the retained image as ${held.ref} exited ${back.code}: ${back.stderr.trim()}` };
    const up = await docker(ctx, [...compose, 'up', '-d', '--no-deps', '--pull', 'never', service], { timeoutMs: 300_000 });
    if (up.code !== 0) return { ok: false, before, result: `docker compose up ${service} exited ${up.code}: ${up.stderr.trim()}` };
    // the image just left becomes the retained one, so a second rollback goes forward again
    await docker(ctx, ['tag', held.id, tag]);
    const after = await inspect(ctx, p.target);
    return { ok: after.running, before, after, result: `${service} of compose project ${project} rolled back to the retained image: ${before.imageId} -> ${after.imageId}` };
  },
};

/**
 * A plain docker or compose host shared by projects is scoped by its config: the container must carry
 * the compose project the machine names, or the label forge.project=<slug>. Read from the container's
 * own labels, never from the caller, before any action touches it.
 */
async function scopedLabels(ctx, target) {
  const r = await docker(ctx, ['inspect', '--type', 'container', '--format', '{{json .Config.Labels}}', target]);
  if (r.code !== 0) throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `docker could not inspect ${target}: ${r.stderr.trim()}`);
  const labels = JSON.parse(r.stdout.trim() || 'null') ?? {};
  const { scope } = ctx.server;
  const [key, want] = scope.label ? scope.label.split('=') : ['com.docker.compose.project', scope.composeProject];
  if (labels[key] !== want) {
    throw new AgentRefusal('AGENT_TARGET_OUT_OF_SCOPE', `${target} is not in ${scope.label ? `label ${scope.label}` : `compose project ${scope.composeProject}`} on ${ctx.server.name}; this machine is shared and the agent acts only inside that scope`);
  }
  return labels;
}

export const dockerActions = Object.fromEntries(
  Object.entries(dockerActionsRaw).map(([name, fn]) => [
    name,
    async (ctx) => {
      if (ctx.server.scope) {
        const { target } = paramsOf(name, { target: ctx.params.target }, T);
        targetAllowed(ctx.server, target);
        await scopedLabels(ctx, target);
      }
      return fn(ctx);
    },
  ]),
);

function targetOf(ctx) {
  return paramsOf('backup_db', ctx.params, { target: ['name', true], db: ['name', true], user: ['name', false] })
    .target;
}
