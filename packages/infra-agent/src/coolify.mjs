// The Coolify executor (ISS-1847, REQ-126 BC-5): named commands over Coolify's REST API for the
// applications the machine's operator listed. The API token is the host's, read from the environment
// variable its config names; it is never sent to core and never appears in what the agent reports.

import { childEnv } from './exec.mjs';
import { backupDb, backupParamsOf as backupParamsOfKind } from './backup.mjs';
import { AgentRefusal, envChangeOf, paramsOf, targetAllowed, unsupported } from './params.mjs';
import { tailChars } from './scrub.mjs';

const A = { target: ['name', true] };

/**
 * Every Coolify call is filtered to the applications the machine declared. The team token reaches all
 * of the team's applications, so the agent is the filter: a path naming an application outside
 * `targets`, or any path that is not one application's own (a list, servers, teams), is refused by
 * name before the token is read.
 */
export function assertDeclaredPath(server, path) {
  const m = /^\/applications\/([^/?]+)(?:\/|$)/.exec(path) ?? /^\/deploy\?uuid=([^&]+)&/.exec(path);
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

// Shell on a Coolify host: the agent holds the docker socket too (config `shell`), and a session is
// `docker exec` into a container of a declared application. Coolify v4 names a container
// `<application uuid>-<YYYYMMDDTHHMMSS>` (a compose application: `<compose service>-<uuid>-<timestamp>`,
// and the label `com.docker.compose.service` carries the service); an older shape is `<uuid>` or
// `<uuid>-<digits>`. Every one carries `coolify.type=application`. The uuid must be the whole token:
// a prefix is accepted only with the timestamp after the uuid, so `sidecar-<uuid>` stays refused. The
// container is resolved here from that name and never taken from the caller.
const STAMP = '\\d{8}T\\d{6}';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Containers of the application, as `{ name, service }` sorted by name; `service` is the compose service or null. */
export async function appContainers(ctx, uuid, type = 'application') {
  const extra = ctx.server.shell?.dockerHost ? { DOCKER_HOST: ctx.server.shell.dockerHost } : {};
  const r = await ctx.run(
    'docker',
    ['ps', '--filter', `name=${uuid}`, '--filter', `label=coolify.type=${type}`, '--format', '{{.Names}}\t{{.Label "com.docker.compose.service"}}'],
    { env: childEnv(extra) },
  );
  if (r.code !== 0) throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `docker could not list the containers of application ${uuid}: ${r.stderr.trim()}`);
  const id = escapeRe(uuid);
  const plain = new RegExp(`^${id}(?:-${STAMP})?(?:-[0-9]+)?$`);
  const composed = new RegExp(`^[a-z0-9][a-z0-9_.-]*-${id}-${STAMP}(?:-[0-9]+)?$`);
  return r.stdout
    .split('\n')
    .map((l) => l.split('\t'))
    .map(([n, svc]) => ({ name: (n ?? '').trim(), service: (svc ?? '').trim() || null }))
    .filter((c) => plain.test(c.name) || composed.test(c.name))
    .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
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
    const before = appOf(await api(ctx, 'GET', `/applications/${p.target}`));
    await api(ctx, 'POST', `/applications/${p.target}/restart`);
    return { ok: true, before, result: `restart of ${p.target} queued in coolify` };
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
  // The dump runs as a database user inside the declared resource's own container (a Coolify database
  // resource, else an application's container) through the host docker the machine's shell names, so
  // no password is read here and the file stays in the machine's backupDir (BC-8, BC-9).
  async backup_db(ctx) {
    if (!ctx.server.shell) throw unsupported('coolify', 'backup_db');
    const p = backupParamsOfKind('coolify', ctx.params);
    targetAllowed(ctx.server, p.target);
    const found = [...(await appContainers(ctx, p.target, 'database')), ...(await appContainers(ctx, p.target, 'application'))];
    if (found.length === 0) {
      throw new AgentRefusal('AGENT_NO_OWNED_POD', `resource ${p.target} has no running database or application container on this host, so there is nothing to dump from`);
    }
    const env = dockerEnv(ctx);
    return backupDb(ctx, {
      exec: { file: 'docker', env, args: ['exec', found[0].name] },
      execStdin: { file: 'docker', env, args: ['exec', '-i', found[0].name] },
    });
  },
  // Runs the image Coolify kept: the application is pointed back at the tag or commit of the newest
  // kept image other than the running one, and deployed without a rebuild (force=false), so Coolify
  // finds that image on the host and starts it. Nothing changes if no other image is kept.
  async rollback(ctx) {
    if (!ctx.server.shell) throw unsupported('coolify', 'rollback');
    const p = paramsOf('rollback', ctx.params, A);
    targetAllowed(ctx.server, p.target);
    const app = await api(ctx, 'GET', `/applications/${p.target}`);
    const before = appOf(app);
    const image = typeof app.docker_registry_image_name === 'string' && app.docker_registry_image_name ? app.docker_registry_image_name : null;
    const [running] = await appContainers(ctx, p.target);
    if (!running) throw new AgentRefusal('AGENT_NO_OWNED_POD', `application ${p.target} has no running container on this host, so the image it runs cannot be told from the ones kept`);
    const ins = await ctx.run('docker', ['inspect', '--format', '{{.Image}}', running.name], { env: dockerEnv(ctx) });
    const runningId = ins.stdout.trim();
    if (ins.code !== 0 || !runningId) throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `docker could not read the image of ${running.name}: ${ins.stderr.trim()}`);
    const kept = (await keptImages(ctx, image ?? p.target)).filter((i) => i.id !== runningId);
    if (kept.length === 0) {
      throw new AgentRefusal('AGENT_NO_RETAINED_IMAGE', `no image other than the running one is kept on this host for ${p.target}, so there is nothing to roll back to`);
    }
    const [back] = kept;
    before.commit = app.git_commit_sha ?? null;
    await api(ctx, 'PATCH', `/applications/${p.target}`, image ? { docker_registry_image_tag: back.tag } : { git_commit_sha: back.tag });
    const out = await api(ctx, 'POST', `/deploy?uuid=${encodeURIComponent(p.target)}&force=false`);
    return {
      ok: true,
      before,
      after: { ...before, [image ? 'tag' : 'commit']: back.tag, imageId: back.id.slice(0, 19) },
      result: `${p.target} pointed back at kept image ${back.tag} and deployment queued without a rebuild: ${JSON.stringify(out).slice(0, 200)}`,
    };
  },
};
