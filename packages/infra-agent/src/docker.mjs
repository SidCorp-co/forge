// The docker executor (ISS-1847, REQ-126 BC-4, BC-5, BC-9): named commands against the containers
// the machine's operator listed. Each is one `docker` argv built from checked parameters.

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backupDb } from './backup.mjs';
import { addService, removeService } from './compose-service.mjs';
import { childEnv } from './exec.mjs';
import { AgentRefusal, envChangeOf, paramsOf, SECRET_NAME, targetAllowed, unsupported } from './params.mjs';
import { namedRead, scriptDeploy } from './scripts.mjs';
import { tailChars, tailMarked } from './scrub.mjs';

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
    imageId: c.Image ?? '',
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

const safeName = (project, service) => `${project}-${service}`.toLowerCase().replace(/[^a-z0-9_.-]/g, '-');

/** What this agent has set on a compose service: its environment and the image tag a versioned deploy pinned. */
function overridePathOf(ctx, project, service) {
  return ctx.server.envDir ? join(ctx.server.envDir, `${safeName(project, service)}.override.json`) : null;
}

// compose interpolates `$` in a file it reads, so a value is stored with it doubled and read back single
const escapeDollar = (v) => v.replaceAll('$', '$$$$');
const unescapeDollar = (v) => v.replaceAll('$$', '$');

function readOverride(path, service) {
  if (!path || !existsSync(path)) return { raw: null, environment: {}, image: null };
  const raw = readFileSync(path, 'utf8');
  const entry = JSON.parse(raw)?.services?.[service] ?? {};
  return {
    raw,
    environment: Object.fromEntries(Object.entries(entry.environment ?? {}).map(([k, v]) => [k, unescapeDollar(String(v))])),
    image: entry.image ?? null,
  };
}

function writeOverride(path, service, { environment, image }) {
  const entry = {};
  if (Object.keys(environment).length) entry.environment = Object.fromEntries(Object.entries(environment).map(([k, v]) => [k, escapeDollar(v)]));
  if (image) entry.image = image;
  if (Object.keys(entry).length === 0) {
    if (existsSync(path)) unlinkSync(path);
    return;
  }
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify({ services: { [service]: entry } }), { mode: 0o600 });
  renameSync(tmp, path);
}

/** Puts the override file back as it was when a command that changed it did not come up. */
function restoreOverride(path, raw) {
  if (raw === null) {
    if (existsSync(path)) unlinkSync(path);
    return;
  }
  writeFileSync(path, raw, { mode: 0o600 });
}

/** The compose project, service and argv base of a container, with the override this agent keeps for it. */
function composeOf(ctx, labels, target, doing) {
  const project = labels['com.docker.compose.project'];
  const service = labels['com.docker.compose.service'];
  const dir = labels['com.docker.compose.project.working_dir'];
  const files = (labels['com.docker.compose.project.config_files'] ?? '').split(',').filter(Boolean);
  if (!project || !service || !dir) {
    throw new AgentRefusal('AGENT_TARGET_NOT_COMPOSE', `${target} carries no compose labels, so there is no compose service to ${doing}`);
  }
  // The env file(s) the project was started with (`docker compose --env-file`); without them the variables the
  // compose file interpolates are missing. A listed file that is gone is refused by name (half the variables would be a
  // silent substitution); file contents are never read.
  const listed = (labels['com.docker.compose.project.environment_file'] ?? '').split(',').filter(Boolean);
  const absent = listed.filter((f) => !existsSync(f));
  if (absent.length > 0) {
    throw new AgentRefusal('AGENT_COMPOSE_ENV_FILE_MISSING', `${target}'s compose project was started with --env-file ${listed.join(', ')}, and ${absent.join(', ')} ${absent.length === 1 ? 'does' : 'do'} not exist on this host, so there is no way to ${doing} ${service} with all its variables`);
  }
  const path = overridePathOf(ctx, project, service);
  const extra = path && existsSync(path) ? [path] : [];
  return { project, service, path, base: ['compose', '-p', project, '--project-directory', dir, ...listed.flatMap((f) => ['--env-file', f]), ...[...files, ...extra].flatMap((f) => ['-f', f])] };
}

/** The image reference with its tag swapped for the version. */
function atVersion(ref, version) {
  const repo = ref.includes('@') ? ref.slice(0, ref.indexOf('@')) : ref.replace(/:[^:/]*$/, '');
  return `${repo}:${version}`;
}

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
  // An environment variable of a compose service lives in a small override file this agent keeps in the
  // machine's envDir, which compose reads after the project's own files; the service is then recreated.
  // The values go to that file (mode 0600) and nowhere else: results and history carry names only.
  async set_env(ctx) {
    const p = paramsOf('set_env', ctx.params, { ...T, env: ['env', false], unset: ['unset', false] });
    const change = envChangeOf(p, ctx);
    if (!ctx.server.scope) throw unsupported('docker', 'set_env');
    targetAllowed(ctx.server, p.target);
    if (!ctx.server.envDir) {
      throw new AgentRefusal('AGENT_ENV_DIR_UNSET', `${ctx.server.name} has no envDir in this agent's config, so there is nowhere to keep a service's environment`);
    }
    const labels = await scopedLabels(ctx, p.target);
    const { project, service, path } = composeOf(ctx, labels, p.target, 'set the environment of');
    const before = await inspect(ctx, p.target);
    const held = readOverride(path, service);
    // only a variable this agent's own file holds can be unset; one the project's compose files set is theirs
    const notHeld = change.unset.filter((k) => !(k in held.environment));
    if (notHeld.length) {
      throw new AgentRefusal('AGENT_ENV_NOT_HELD', `${notHeld.filter((n) => !SECRET_NAME.test(n)).join(', ') || `${notHeld.length} variable(s)`} not set through this agent on ${p.target}, so there is nothing of the agent's to unset; the project's own compose files set the rest`);
    }
    const environment = { ...held.environment, ...change.set };
    for (const k of change.unset) delete environment[k];
    const next = { environment, image: held.image };
    writeOverride(path, service, next);
    const { base } = composeOf(ctx, labels, p.target, 'set the environment of');
    const up = await docker(ctx, [...base, 'up', '-d', '--no-deps', service], { timeoutMs: 300_000 });
    if (up.code !== 0) {
      restoreOverride(path, held.raw);
      return { ok: false, before, result: `docker compose up ${service} exited ${up.code}: ${up.stderr.trim()}; the environment was left as it was` };
    }
    const after = await inspect(ctx, p.target);
    const shown = Object.keys(change.set).filter((n) => !SECRET_NAME.test(n));
    const gone = change.unset.filter((n) => !SECRET_NAME.test(n));
    return {
      ok: after.running,
      before: { ...before, envNames: Object.keys(held.environment).filter((n) => !SECRET_NAME.test(n)) },
      after: { ...after, envNames: Object.keys(next.environment).filter((n) => !SECRET_NAME.test(n)) },
      result: `${service} of compose project ${project} recreated with ${Object.keys(change.set).length} variables set${shown.length ? `: ${shown.join(', ')}` : ''}${change.unset.length ? `, ${change.unset.length} unset${gone.length ? `: ${gone.join(', ')}` : ''}` : ''}`,
    };
  },
  set_command: () => {
    throw unsupported('docker', 'set_command');
  },
  // pull and up of the compose service the container belongs to; only a machine scoped by compose
  // project or label takes it, and the compose files come from the container's own labels.
  async deploy(ctx) {
    const p = paramsOf('deploy', ctx.params, { ...T, version: ['version', false] });
    if (!ctx.server.scope) throw unsupported('docker', 'deploy');
    targetAllowed(ctx.server, p.target);
    if (p.version && !ctx.server.envDir) {
      throw new AgentRefusal('AGENT_ENV_DIR_UNSET', `${ctx.server.name} has no envDir in this agent's config, so there is nowhere to keep the pinned ${p.version}`);
    }
    const labels = await scopedLabels(ctx, p.target);
    const { project, service, path } = composeOf(ctx, labels, p.target, 'pull and bring up');
    const before = await inspect(ctx, p.target);
    const held = await imageOf(ctx, p.target);
    const kept = readOverride(path, service);
    // a versioned deploy pins the tag in the override; a plain one lets the compose file's own tag rule again
    const image = p.version ? atVersion(held.ref, p.version) : null;
    const pinChanges = kept.image !== image;
    const keep = await docker(ctx, ['tag', held.id, retainedTag(project, service)]);
    if (keep.code !== 0) {
      return { ok: false, before, result: `docker could not keep ${before.imageId} as the rollback image (exit ${keep.code}: ${keep.stderr.trim()}), so nothing was pulled` };
    }
    if (pinChanges) writeOverride(path, service, { environment: kept.environment, image });
    const undo = () => {
      if (pinChanges) restoreOverride(path, kept.raw);
    };
    const { base } = composeOf(ctx, labels, p.target, 'pull and bring up');
    const pull = await docker(ctx, [...base, 'pull', service], { timeoutMs: 300_000 });
    if (pull.code !== 0) {
      undo();
      return { ok: false, before, result: `docker compose pull ${service} exited ${pull.code}: ${pull.stderr.trim()}` };
    }
    const up = await docker(ctx, [...base, 'up', '-d', '--no-deps', service], { timeoutMs: 300_000 });
    if (up.code !== 0) {
      undo();
      return { ok: false, before, result: `docker compose up ${service} exited ${up.code}: ${up.stderr.trim()}` };
    }
    const after = { ...(await inspect(ctx, p.target)), kept: { image: retainedTag(project, service), imageId: held.id } };
    return { ok: after.running, before, after, result: `${service} of compose project ${project} pulled and brought up${p.version ? ` at ${p.version}` : ''}: image ${before.imageId} -> ${after.imageId}` };
  },
  async exec(ctx) {
    const p = paramsOf('exec', ctx.params, { ...T, command: ['argv', true] });
    targetAllowed(ctx.server, p.target);
    const r = await docker(ctx, ['exec', p.target, ...p.command], { timeoutMs: 120_000 });
    const out = tailMarked(`${r.stdout}${r.stderr}`.trim() || '(no output)', 3800);
    return { ok: r.code === 0 && !r.timedOut, after: { exitCode: r.code, timedOut: r.timedOut === true }, result: r.code === 0 ? out : `exec in ${p.target} exited ${r.code}${r.timedOut ? ' (timed out)' : ''}: ${out}` };
  },
  // brings the compose service back to the image the last deploy retained: the retained image is
  // tagged back as the reference the container was started from and compose is told not to pull.
  async rollback(ctx) {
    const p = paramsOf('rollback', ctx.params, T);
    if (!ctx.server.scope) throw unsupported('docker', 'rollback');
    targetAllowed(ctx.server, p.target);
    const labels = await scopedLabels(ctx, p.target);
    const { project, service, base: compose } = composeOf(ctx, labels, p.target, 'roll back');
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
    const back = await docker(ctx, ['tag', retainedId, held.ref]);
    if (back.code !== 0) return { ok: false, before, result: `docker tag of the retained image as ${held.ref} exited ${back.code}: ${back.stderr.trim()}` };
    const up = await docker(ctx, [...compose, 'up', '-d', '--no-deps', '--pull', 'never', service], { timeoutMs: 300_000 });
    if (up.code !== 0) return { ok: false, before, result: `docker compose up ${service} exited ${up.code}: ${up.stderr.trim()}` };
    const after = { ...(await inspect(ctx, p.target)), kept: { image: tag, imageId: retainedId } };
    if (after.imageId !== retainedId) {
      return { ok: false, before, after, result: `AGENT_ROLLBACK_IMAGE_MISMATCH: ${p.target} was asked to run the kept image ${retainedId} and its container runs ${after.imageId || 'none that could be read'}; the rollback is not recorded as done` };
    }
    // the image just left becomes the retained one, so a second rollback goes forward again
    await docker(ctx, ['tag', held.id, tag]);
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
    throw new AgentRefusal('AGENT_TARGET_OUT_OF_SCOPE', `${target} is not in ${scope.label ? `label ${scope.label}` : `compose project ${scope.composeProject}`} on ${ctx.server.name}${ctx.server.service ? ` for service ${ctx.server.service}` : ''}; this machine is shared and the agent acts only inside that scope`);
  }
  return labels;
}

const dockerGuarded = Object.fromEntries(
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

// the operator's deploy script, named reads and an added service name no container, so they run ahead of the target guard
export const dockerActions = {
  ...dockerGuarded,
  deploy: (ctx) => (ctx.params.script !== undefined ? scriptDeploy(ctx, ctx.run) : dockerGuarded.deploy(ctx)),
  read: (ctx) => namedRead(ctx, ctx.run),
  add_service: (ctx) => addService(ctx, docker),
  remove_service: (ctx) => removeService(ctx, docker),
};

function targetOf(ctx) {
  return paramsOf('backup_db', ctx.params, { target: ['name', true], db: ['name', true], user: ['name', false] })
    .target;
}
