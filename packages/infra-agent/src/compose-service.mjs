// REQ-152 BC-8: a service that already stands is never replaced, one that fails to come up leaves no file or container,
// and the agent owns what it added: a ledger beside its compose file makes it a target, and remove_service takes it away.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PROJECT_REF_IN_TEXT } from './handed-values.mjs';
import { AgentRefusal, effectiveScope, unsupported } from './params.mjs';

const SERVICE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const IMAGE = /^[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[a-f0-9]{64})$/;
const PORT = /^(?:(?:\d{1,3}\.){3}\d{1,3}:)?\d{1,5}:\d{1,5}(?:\/(?:tcp|udp))?$/;
const ABS = /^\/(?:[A-Za-z0-9_.@-]+\/?)*$/;
const REL = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;
const VOLUME = /^(?:\/(?:[A-Za-z0-9_.@-]+\/?)*|[a-z0-9][a-z0-9_.-]{0,62}):\/(?:[A-Za-z0-9_.@-]+\/?)*(?::(?:ro|rw))?$/;
const noDots = (p) => !p.split(/[/:]/).some((s) => s === '..' || s === '.');

const invalid = (what) => new AgentRefusal('AGENT_PARAM_INVALID', `add_service ${what}`);

function paramsOfService(params) {
  const extra = Object.keys(params).find((k) => !['name', 'image', 'ports', 'volumes', 'files'].includes(k));
  if (extra !== undefined) throw new AgentRefusal('AGENT_PARAM_UNKNOWN', `add_service takes name, image, ports, volumes and files, not "${extra}"`);
  const { name, image, ports = [], volumes = [], files = [] } = params;
  if (typeof name !== 'string' || !SERVICE.test(name)) throw invalid('needs "name", a compose service name');
  if (typeof image !== 'string' || !IMAGE.test(image)) throw invalid('needs "image", an image reference with a tag or digest');
  if (!Array.isArray(ports) || !ports.every((p) => typeof p === 'string' && PORT.test(p))) throw invalid('"ports" are [ip:]host:container');
  if (!Array.isArray(volumes) || !volumes.every((v) => typeof v === 'string' && VOLUME.test(v) && noDots(v))) throw invalid('"volumes" are <host path or volume>:<container path>[:ro|:rw]');
  const ok = (f) => f && typeof f.path === 'string' && REL.test(f.path) && noDots(f.path) && typeof f.mount === 'string' && ABS.test(f.mount) && noDots(f.mount) && typeof f.content === 'string';
  if (!Array.isArray(files) || !files.every(ok)) throw invalid('"files" are { path, mount, content }');
  return { name, image, ports, volumes, files };
}

function projectOf(scope) {
  if (scope.composeProject) return { project: scope.composeProject, labels: {} };
  const [key, value] = scope.label.split('=');
  return { project: `forge-${value}`, labels: { [key]: value } };
}

const LEDGER = 'forge-service.json';
const serviceDir = (server, project, name) => join(server.envDir, 'services', `${project}-${name}`);
const composeOf = (project, dir, name, ...verb) => ['compose', '-p', project, '--project-directory', dir, '-f', join(dir, 'compose.json'), ...verb, name];
const containersOf = (project, name) => ['ps', '-a', '--filter', `label=com.docker.compose.project=${project}`, '--filter', `label=com.docker.compose.service=${name}`, '--format', '{{.Names}}'];

function scopedWithDir(ctx, action) {
  if (!ctx.server.scope) throw unsupported('docker', action);
  if (!ctx.server.envDir) {
    throw new AgentRefusal('AGENT_ENV_DIR_UNSET', `${ctx.server.name} has no envDir in this agent's config, so there is nowhere to keep a new service's files`);
  }
}

function scopesOf(server) {
  const scopes = new Map();
  for (const scope of [server.scope, ...Object.values(server.services ?? {}).map((s) => effectiveScope(server, s))]) {
    if (scope && !scopes.has(projectOf(scope).project)) scopes.set(projectOf(scope).project, scope);
  }
  return scopes;
}

function addedOn(server) {
  if (server.kind !== 'docker' || !server.envDir) return [];
  const root = join(server.envDir, 'services');
  const scopes = scopesOf(server);
  if (scopes.size === 0 || !existsSync(root)) return [];
  return readdirSync(root).flatMap((dir) => {
    try {
      const held = JSON.parse(readFileSync(join(root, dir, LEDGER), 'utf8'));
      const scope = scopes.get(held.project);
      const ok = scope && SERVICE.test(held.service) && dir === `${held.project}-${held.service}`;
      return ok ? [{ service: held.service, project: held.project, scope, container: `${held.project}-${held.service}-1` }] : [];
    } catch {
      return [];
    }
  });
}

export function withAddedServices(server) {
  const added = addedOn(server);
  if (added.length === 0) return server;
  const targets = [...new Set([...server.targets, ...added.map((a) => a.container)])];
  if (!server.services) return { ...server, targets };
  const machineProject = server.scope ? projectOf(server.scope).project : null;
  const own = added.filter((a) => !Object.hasOwn(server.services, a.service));
  const entry = (a) => ({ targets: [a.container], ...(a.project === machineProject ? {} : { scope: a.scope }) });
  return { ...server, targets, services: { ...server.services, ...Object.fromEntries(own.map((a) => [a.service, entry(a)])) } };
}

export async function addService(ctx, docker) {
  const p = paramsOfService(ctx.params);
  scopedWithDir(ctx, 'add_service');
  const unhanded = p.files.filter((f) => new RegExp(PROJECT_REF_IN_TEXT.source).test(f.content)).map((f) => f.path);
  if (unhanded.length) {
    throw new AgentRefusal('AGENT_PROJECT_VALUE_NOT_HANDED', `${unhanded.join(', ')} still name a project secret core did not hand with the claim, so nothing was written`);
  }
  const { project, labels } = projectOf(ctx.server.scope);
  const standing = await docker(ctx, containersOf(project, p.name));
  if (standing.code !== 0) throw new AgentRefusal('AGENT_COMMAND_FAILED', `docker ps exited ${standing.code}: ${standing.stderr.trim()}`);
  const dir = serviceDir(ctx.server, project, p.name);
  if (standing.stdout.trim() || existsSync(dir)) {
    throw new AgentRefusal('AGENT_SERVICE_EXISTS', `${p.name} already stands in compose project ${project}; an add never replaces a service, a deploy or set_env changes one`);
  }
  const container = `${project}-${p.name}-1`;
  let up;
  try {
    const mounts = p.files.map((f) => {
      const path = join(dir, 'files', f.path);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, f.content, { mode: 0o600 });
      return `${path}:${f.mount}:ro`;
    });
    const service = { image: p.image, container_name: container, restart: 'unless-stopped', ...(p.ports.length ? { ports: p.ports } : {}), volumes: [...p.volumes, ...mounts], ...(Object.keys(labels).length ? { labels } : {}) };
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, 'compose.json'), JSON.stringify({ services: { [p.name]: service } }), { mode: 0o600 });
    up = await docker(ctx, composeOf(project, dir, p.name, 'up', '-d'), { timeoutMs: 300_000 });
    if (up.code === 0) writeFileSync(join(dir, LEDGER), JSON.stringify({ service: p.name, project }), { mode: 0o600 });
  } catch (e) {
    await clearFailedAdd(ctx, docker, project, dir, p.name);
    throw e;
  }
  if (up.code !== 0) {
    await clearFailedAdd(ctx, docker, project, dir, p.name);
    return { ok: false, result: `docker compose up ${p.name} exited ${up.code}: ${up.stderr.trim()}; any container it created and the files written for it were removed` };
  }
  const files = p.files.map((f) => f.path);
  return {
    ok: true,
    after: { service: p.name, project, container, image: p.image, ports: p.ports, files },
    result: `${p.name} added to compose project ${project} from ${p.image} and started${p.ports.length ? `, ports ${p.ports.join(', ')}` : ''}; ${files.length} file(s) written${files.length ? `: ${files.join(', ')}` : ''}. Later orders name service ${p.name} and target ${container}; remove_service takes it away`,
  };
}

async function clearFailedAdd(ctx, docker, project, dir, name) {
  if (existsSync(join(dir, 'compose.json'))) {
    await docker(ctx, composeOf(project, dir, name, 'rm', '--stop', '--force')).catch(() => null);
  }
  rmSync(dir, { recursive: true, force: true });
}

export async function removeService(ctx, docker) {
  const extra = Object.keys(ctx.params).find((k) => k !== 'name');
  if (extra !== undefined) throw new AgentRefusal('AGENT_PARAM_UNKNOWN', `remove_service takes name, not "${extra}"`);
  const { name } = ctx.params;
  if (typeof name !== 'string' || !SERVICE.test(name)) throw new AgentRefusal('AGENT_PARAM_INVALID', 'remove_service needs "name", a compose service name');
  scopedWithDir(ctx, 'remove_service');
  const { project } = projectOf(ctx.server.scope);
  if (!addedOn(ctx.server).some((a) => a.service === name && a.project === project)) {
    throw new AgentRefusal('AGENT_SERVICE_NOT_ADDED', `${name} was not added by this agent in compose project ${project} on ${ctx.server.name}, so nothing of it is removed; an order removes only a service an add_service created`);
  }
  const dir = serviceDir(ctx.server, project, name);
  const gone = await docker(ctx, composeOf(project, dir, name, 'rm', '--stop', '--force'), { timeoutMs: 120_000 });
  if (gone.code !== 0) {
    return { ok: false, result: `docker compose rm ${name} exited ${gone.code}: ${gone.stderr.trim()}; its files were kept, so the remove can be ordered again` };
  }
  const left = await docker(ctx, containersOf(project, name));
  if (left.code !== 0 || left.stdout.trim()) {
    return { ok: false, result: `${name} still has a container in compose project ${project} (${left.stdout.trim() || left.stderr.trim()}); its files were kept, so the remove can be ordered again` };
  }
  rmSync(dir, { recursive: true, force: true });
  return { ok: true, after: { service: name, project, removed: true }, result: `${name} stopped and removed from compose project ${project}, with the files written for it` };
}
