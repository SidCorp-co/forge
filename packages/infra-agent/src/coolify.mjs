// The Coolify executor (ISS-1847, REQ-126 BC-5): named commands over Coolify's REST API for the
// applications the machine's operator listed. The API token is the host's, read from the environment
// variable its config names; it is never sent to core and never appears in what the agent reports.

import { childEnv, runFile } from './exec.mjs';
import { networkDump } from './backup-network.mjs';
import { backupDb, backupParamsOf as backupParamsOfKind } from './backup.mjs';
import { AgentRefusal, envChangeOf, paramsOf, targetAllowed, unsupported } from './params.mjs';
import { appContainers } from './coolify-containers.mjs';
import { containerLogs } from './container-logs.mjs';
import { tailChars } from './scrub.mjs';

const A = { target: ['name', true] };

/**
 * Every Coolify call is filtered to the applications the machine declared. The team token reaches all
 * of the team's applications, so the agent is the filter: a path naming an application outside
 * `targets`, or any path that is not one application's own (a list, servers, teams), is refused by
 * name before the token is read.
 */
export function assertDeclaredPath(server, path) {
  const m = /^\/applications\/([^/?]+)(?:\/|$)/.exec(path) ?? /^\/deployments\/applications\/([^/?]+)\?/.exec(path) ?? /^\/deploy\?uuid=([^&]+)&/.exec(path);
  if (!m) {
    throw new AgentRefusal('AGENT_COOLIFY_CALL_UNSCOPED', `coolify ${path} is not a call on one declared application of ${server.name}; the agent makes only per-application calls`);
  }
  const uuid = decodeURIComponent(m[1]);
  if (!server.targets.includes(uuid)) {
    throw new AgentRefusal('AGENT_COOLIFY_APP_NOT_DECLARED', `application ${uuid} is not one this agent declares for ${server.name}${server.service ? ` (service ${server.service})` : ''}; the team token reaches it but this project does not`);
  }
  return uuid;
}

async function api(ctx, method, path, body) {
  assertDeclaredPath(ctx.server, path);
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

const dockerEnv = (ctx) => childEnv(ctx.server.shell?.dockerHost ? { DOCKER_HOST: ctx.server.shell.dockerHost } : {});

/** Images of `repo` on the host, newest first, as `{ tag, id }` with the full image id; a build stage image (`-build`) and `latest` are not rollback targets. */
async function keptImages(ctx, repo) {
  const r = await ctx.run('docker', ['images', repo, '--no-trunc', '--format', '{{.Tag}}\t{{.ID}}'], { env: dockerEnv(ctx) });
  if (r.code !== 0) throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `docker could not list the images of ${repo}: ${r.stderr.trim()}`);
  return r.stdout
    .split('\n')
    .map((l) => l.split('\t'))
    .map(([tag, id]) => ({ tag: (tag ?? '').trim(), id: (id ?? '').trim() }))
    .filter((i) => i.tag && i.id && i.tag !== '<none>' && i.tag !== 'latest' && !i.tag.endsWith('-build'));
}

async function containerImageId(ctx, name) {
  const ins = await ctx.run('docker', ['inspect', '--format', '{{.Image}}', name], { env: dockerEnv(ctx) });
  const id = ins.stdout.trim();
  if (ins.code !== 0 || !id) throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `docker could not read the image of ${name}: ${ins.stderr.trim()}`);
  return id;
}

/** The image id the application's container runs once it differs from `was` (or the last one seen), polled for up to ~90 s. */
async function imageAfter(ctx, uuid, was, wanted) {
  const sleep = ctx.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let seen = null;
  for (let i = 0; i < 18; i += 1) {
    const [now] = await appContainers(ctx, uuid);
    seen = now ? await containerImageId(ctx, now.name).catch(() => null) : null;
    if (seen === wanted) return seen;
    if (i < 17) await sleep(5000);
  }
  return seen;
}

const appOf = (a) => ({ status: a.status ?? null, name: a.name ?? null, image: a.docker_registry_image_name ?? null, tag: a.docker_registry_image_tag ?? null });

/** What an application runs: Coolify's image name and tag, and (with a host docker) the whole id of the image its container runs. */
async function deployedImage(ctx, uuid) {
  const s = appOf(await api(ctx, 'GET', `/applications/${uuid}`));
  if (!ctx.server.shell) return { image: s.image, tag: s.tag, imageId: null };
  const [running] = await appContainers(ctx, uuid);
  if (!running) return { image: s.image, tag: s.tag, imageId: null };
  const ins = await ctx.run('docker', ['inspect', '--format', '{{.Image}}', running.name], { env: dockerEnv(ctx) });
  return { image: s.image, tag: s.tag, imageId: ins.code === 0 && ins.stdout.trim() ? ins.stdout.trim() : null };
}

/** What an application reads as now: Coolify's status, name, image and tag, and (with a host docker) the image its container runs and when it started. */
async function runningState(ctx, uuid) {
  const s = appOf(await api(ctx, 'GET', `/applications/${uuid}`));
  if (!ctx.server.shell) return s;
  const [running] = await appContainers(ctx, uuid);
  if (!running) return { ...s, imageId: null, startedAt: null };
  const ins = await ctx.run('docker', ['inspect', '--format', '{{.Image}}\t{{.State.StartedAt}}', running.name], { env: dockerEnv(ctx) });
  const [imageId, startedAt] = ins.code === 0 ? ins.stdout.trim().split('\t') : [];
  return { ...s, imageId: imageId || null, startedAt: startedAt || null };
}

const RESTART_POLLS = 24;
const POLL_EVERY_MS = 5000;
const RESTART_WAIT_S = (RESTART_POLLS * POLL_EVERY_MS) / 1000;
const DONE = 'finished';
const ENDED_BADLY = ['failed', 'cancelled-by-user', 'cancelled'];

/** The state Coolify gives the deployment a restart was queued as, once it has ended, or the last one read within the wait; null where Coolify lists none. */
async function restartEnd(ctx, uuid, deployment) {
  const sleep = ctx.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let seen = null;
  for (let i = 0; i < RESTART_POLLS; i += 1) {
    const listed = await api(ctx, 'GET', `/deployments/applications/${uuid}?skip=0&take=10`);
    const row = (listed.deployments ?? []).find((d) => d.deployment_uuid === deployment);
    seen = row?.status ?? seen;
    if (seen === DONE || ENDED_BADLY.includes(seen)) return seen;
    if (i < RESTART_POLLS - 1) await sleep(POLL_EVERY_MS);
  }
  return seen;
}

export { appContainers };

export const coolifyActions = {
  async status(ctx) {
    const p = paramsOf('status', ctx.params, A);
    const s = appOf(await api(ctx, 'GET', `/applications/${targetAllowed(ctx.server, p.target)}`));
    return { ok: true, after: s, result: `${s.name}: ${s.status}` };
  },
  // Read from the app's own containers over the host docker endpoint, never through Coolify's logs API:
  // that API needs a credential wide enough to read every app's settings (BC-4).
  async logs(ctx) {
    const p = paramsOf('logs', ctx.params, { ...A, tail: ['tail', false] });
    targetAllowed(ctx.server, p.target);
    const run = ctx.run ?? runFile;
    const text = await containerLogs({ server: ctx.server, uuid: p.target, tail: p.tail ?? 100, run, env: ctx.env });
    return { ok: true, result: text };
  },
  async set_env(ctx) {
    const p = paramsOf('set_env', ctx.params, { ...A, env: ['env', false], unset: ['unset', false] });
    const change = envChangeOf(p);
    targetAllowed(ctx.server, p.target);
    const had = await api(ctx, 'GET', `/applications/${p.target}/envs`);
    const held = Array.isArray(had) ? had : [];
    const names = held.map((e) => e.key);
    // Coolify PATCHes only a variable the application already holds (a new name answers 404) and
    // removes one by its own uuid, so the held list decides: POST creates, PATCH updates, DELETE
    // unsets, and an unset of a name not held is a reported no-op. A value is never reported.
    const changes = {};
    for (const [key, value] of Object.entries(change.set)) {
      const isHeld = names.includes(key);
      await api(ctx, isHeld ? 'PATCH' : 'POST', `/applications/${p.target}/envs`, { key, value });
      changes[key] = isHeld ? 'updated' : 'created';
    }
    for (const key of change.unset) {
      const rows = held.filter((x) => x.key === key && x.uuid);
      for (const e of rows) await api(ctx, 'DELETE', `/applications/${p.target}/envs/${encodeURIComponent(e.uuid)}`);
      changes[key] = names.includes(key) ? 'unset' : 'absent';
    }
    const after = [...new Set([...names, ...Object.keys(change.set)])].filter((n) => !change.unset.includes(n));
    const count = (v) => Object.values(changes).filter((c) => c === v).length;
    return {
      ok: true,
      before: { names },
      after: { names: after },
      changes,
      result: `${count('created')} created, ${count('updated')} updated, ${count('unset')} unset, ${count('absent')} already absent on ${p.target}; they apply from the next restart`,
    };
  },
  async restart(ctx) {
    const p = paramsOf('restart', ctx.params, A);
    targetAllowed(ctx.server, p.target);
    const before = await runningState(ctx, p.target);
    const out = await api(ctx, 'POST', `/applications/${p.target}/restart`);
    // Coolify only queues a restart, so what the application reads as is after only once that
    // deployment has ended; from here a failed read is reported with the before, never thrown away
    let after = null;
    try {
      const end = out.deployment_uuid ? await restartEnd(ctx, p.target, out.deployment_uuid) : null;
      after = await runningState(ctx, p.target);
      if (end === DONE) return { ok: true, before, after, result: `${p.target} restarted: ${before.status} -> ${after.status}` };
      if (ENDED_BADLY.includes(end)) return { ok: false, before, after, result: `AGENT_RESTART_FAILED: coolify ended the restart of ${p.target} as ${end}` };
      const why = out.deployment_uuid ? `coolify still reads it as ${end ?? 'not listed'} after ${RESTART_WAIT_S} seconds` : 'coolify named no deployment for it';
      return { ok: false, before, after, result: `AGENT_RESTART_UNCONFIRMED: the restart of ${p.target} was queued and ${why}; read its status before ordering it again` };
    } catch (e) {
      if (!(e instanceof AgentRefusal)) throw e;
      return { ok: false, before, after, result: `AGENT_RESTART_UNCONFIRMED: the restart of ${p.target} was queued and what followed could not be read (${e.message}); read its status before ordering it again` };
    }
  },
  async deploy(ctx) {
    const p = paramsOf('deploy', ctx.params, A);
    targetAllowed(ctx.server, p.target);
    const before = await deployedImage(ctx, p.target);
    const out = await api(ctx, 'POST', `/deploy?uuid=${encodeURIComponent(p.target)}&force=false`);
    const after = await deployedImage(ctx, p.target);
    return { ok: true, before, after, result: `deployment of ${p.target} queued: ${JSON.stringify(out).slice(0, 300)}` };
  },
  async exec(ctx) {
    if (!ctx.server.shell) throw unsupported('coolify', 'exec');
    const p = paramsOf('exec', ctx.params, { ...A, command: ['argv', true], index: ['index', false], composeService: ['name', false] });
    targetAllowed(ctx.server, p.target);
    assertDeclaredPath(ctx.server, `/applications/${encodeURIComponent(p.target)}`);
    const all = await appContainers(ctx, p.target);
    const picked = p.composeService === undefined ? all : all.filter((c) => c.service === p.composeService);
    const names = picked.map((c) => c.name);
    const index = p.index ?? 0;
    if (index >= names.length) {
      const of = p.composeService === undefined ? '' : ` of compose service ${p.composeService}`;
      throw new AgentRefusal('AGENT_NO_OWNED_POD', `application ${p.target} has ${names.length} running container(s)${of} on this host; index ${index} is past them`);
    }
    const extra = ctx.server.shell.dockerHost ? { DOCKER_HOST: ctx.server.shell.dockerHost } : {};
    const r = await ctx.run('docker', ['exec', names[index], ...p.command], { env: childEnv(extra), timeoutMs: 120_000 });
    const out = tailChars(`${r.stdout}${r.stderr}`.trim() || '(no output)', 3800);
    return { ok: r.code === 0 && !r.timedOut, result: r.code === 0 ? out : `exec in ${names[index]} exited ${r.code}${r.timedOut ? ' (timed out)' : ''}: ${out}` };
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
  // pg_dump runs inside the resource's own container; an app with none is dumped by backup-network.mjs.
  async backup_db(ctx) {
    if (!ctx.server.shell) throw unsupported('coolify', 'backup_db');
    const p = backupParamsOfKind('coolify', ctx.params);
    targetAllowed(ctx.server, p.target);
    const databases = await appContainers(ctx, p.target, 'database');
    const applications = databases.length === 0 ? await appContainers(ctx, p.target, 'application') : [];
    const found = [...databases, ...applications];
    if (found.length === 0) {
      throw new AgentRefusal('AGENT_NO_OWNED_POD', `resource ${p.target} has no running database or application container on this host, so there is nothing to dump from`);
    }
    const env = dockerEnv(ctx);
    const inside = {
      exec: { file: 'docker', env, args: ['exec', found[0].name] },
      execStdin: { file: 'docker', env, args: ['exec', '-i', found[0].name] },
    };
    if (databases.length > 0) return backupDb(ctx, inside);
    const tool = await ctx.run('docker', ['exec', found[0].name, 'pg_dump', '--version'], { env });
    if (tool.code === 0) return backupDb(ctx, { ...inside, probed: true });
    const via = await networkDump(ctx, found[0].name, p.db, env);
    return backupDb(ctx, { ...inside, ...via, probed: true });
  },
  // Coolify's own rollback door, never a PATCH of git_commit_sha (it changes the build hash and rebuilds); done only when the container runs the kept image.
  async rollback(ctx) {
    if (!ctx.server.shell) throw unsupported('coolify', 'rollback');
    const p = paramsOf('rollback', ctx.params, A);
    targetAllowed(ctx.server, p.target);
    const app = await api(ctx, 'GET', `/applications/${p.target}`);
    const before = appOf(app);
    const image = typeof app.docker_registry_image_name === 'string' && app.docker_registry_image_name ? app.docker_registry_image_name : null;
    const [running] = await appContainers(ctx, p.target);
    if (!running) throw new AgentRefusal('AGENT_NO_OWNED_POD', `application ${p.target} has no running container on this host, so the image it runs cannot be told from the ones kept`);
    const runningId = await containerImageId(ctx, running.name);
    const kept = (await keptImages(ctx, image ?? p.target)).filter((i) => i.id !== runningId);
    if (kept.length === 0) {
      throw new AgentRefusal('AGENT_NO_RETAINED_IMAGE', `no image other than the running one is kept on this host for ${p.target}, so there is nothing to roll back to`);
    }
    const [back] = kept;
    before.commit = app.git_commit_sha ?? null;
    before.imageId = runningId;
    if (image) {
      await api(ctx, 'PATCH', `/applications/${p.target}`, { docker_registry_image_tag: back.tag });
      await api(ctx, 'POST', `/deploy?uuid=${encodeURIComponent(p.target)}&force=false`);
    } else {
      const listed = await api(ctx, 'GET', `/applications/${p.target}/rollback-images`);
      if (!JSON.stringify(listed).includes(back.tag)) {
        throw new AgentRefusal('AGENT_ROLLBACK_IMAGE_NOT_LISTED', `image ${back.tag} is on this host but Coolify's rollback-images of ${p.target} does not list it, so Coolify would rebuild it; nothing was changed`);
      }
      await api(ctx, 'POST', `/applications/${p.target}/rollback`, { commit: back.tag });
    }
    const ran = await imageAfter(ctx, p.target, runningId, back.id);
    const after = { ...before, [image ? 'tag' : 'commit']: back.tag, imageId: ran };
    if (ran === back.id) {
      return { ok: true, before, after, result: `${p.target} runs kept image ${back.tag} (${back.id.slice(0, 19)}), read back from its container` };
    }
    return {
      ok: false,
      before,
      after,
      result: `AGENT_ROLLBACK_IMAGE_MISMATCH: ${p.target} was asked to run kept image ${back.tag} (${back.id}) and its container runs ${ran ?? 'none that could be read'}${ran === runningId ? ', the image it ran before' : ''}; the rollback is not recorded as done`,
    };
  },
};
