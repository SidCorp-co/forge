// A new compose service of the ordering project on a scoped docker machine (REQ-152 BC-8): its config
// files written under the machine's envDir with the values core handed at claim, a compose file of
// its own, and `docker compose up`. A service that already stands is never replaced, and what failed
// to come up leaves no file behind. Results and history carry names, never a value.

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PROJECT_REF_IN_TEXT } from './handed-values.mjs';
import { AgentRefusal, unsupported } from './params.mjs';

const SERVICE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const IMAGE = /^[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[a-f0-9]{64})$/;
const PORT = /^(?:(?:\d{1,3}\.){3}\d{1,3}:)?\d{1,5}:\d{1,5}(?:\/(?:tcp|udp))?$/;
const ABS = /^\/(?:[A-Za-z0-9_.@-]+\/?)*$/;
const REL = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;
const VOLUME = /^(?:\/(?:[A-Za-z0-9_.@-]+\/?)*|[a-z0-9][a-z0-9_.-]{0,62}):\/(?:[A-Za-z0-9_.@-]+\/?)*(?::(?:ro|rw))?$/;
const noDots = (p) => !p.split(/[/:]/).some((s) => s === '..' || s === '.');

const invalid = (what) => new AgentRefusal('AGENT_PARAM_INVALID', `add_service ${what}`);

/** The order's params, checked again here: the agent runs only the shape core typed. */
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

/** Where the scoped machine keeps a project's services: its compose project, and the label that keeps it in scope. */
function projectOf(server) {
  if (server.scope.composeProject) return { project: server.scope.composeProject, labels: {} };
  const [key, value] = server.scope.label.split('=');
  return { project: `forge-${value}`, labels: { [key]: value } };
}

export async function addService(ctx, docker) {
  const p = paramsOfService(ctx.params);
  if (!ctx.server.scope) throw unsupported('docker', 'add_service');
  if (!ctx.server.envDir) {
    throw new AgentRefusal('AGENT_ENV_DIR_UNSET', `${ctx.server.name} has no envDir in this agent's config, so there is nowhere to keep a new service's files`);
  }
  const unhanded = p.files.filter((f) => new RegExp(PROJECT_REF_IN_TEXT.source).test(f.content)).map((f) => f.path);
  if (unhanded.length) {
    throw new AgentRefusal('AGENT_PROJECT_VALUE_NOT_HANDED', `${unhanded.join(', ')} still name a project secret core did not hand with the claim, so nothing was written`);
  }
  const { project, labels } = projectOf(ctx.server);
  const standing = await docker(ctx, ['ps', '-a', '--filter', `label=com.docker.compose.project=${project}`, '--filter', `label=com.docker.compose.service=${p.name}`, '--format', '{{.Names}}']);
  if (standing.code !== 0) throw new AgentRefusal('AGENT_COMMAND_FAILED', `docker ps exited ${standing.code}: ${standing.stderr.trim()}`);
  const dir = join(ctx.server.envDir, 'services', `${project}-${p.name}`);
  if (standing.stdout.trim() || existsSync(dir)) {
    throw new AgentRefusal('AGENT_SERVICE_EXISTS', `${p.name} already stands in compose project ${project}; an add never replaces a service, a deploy or set_env changes one`);
  }
  const mounts = p.files.map((f) => {
    const path = join(dir, 'files', f.path);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, f.content, { mode: 0o600 });
    return `${path}:${f.mount}:ro`;
  });
  const compose = join(dir, 'compose.json');
  const service = { image: p.image, restart: 'unless-stopped', ...(p.ports.length ? { ports: p.ports } : {}), volumes: [...p.volumes, ...mounts], ...(Object.keys(labels).length ? { labels } : {}) };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(compose, JSON.stringify({ services: { [p.name]: service } }), { mode: 0o600 });
  const up = await docker(ctx, ['compose', '-p', project, '--project-directory', dir, '-f', compose, 'up', '-d', p.name], { timeoutMs: 300_000 });
  if (up.code !== 0) {
    rmSync(dir, { recursive: true, force: true });
    return { ok: false, result: `docker compose up ${p.name} exited ${up.code}: ${up.stderr.trim()}; the files written for it were removed` };
  }
  const files = p.files.map((f) => f.path);
  return {
    ok: true,
    after: { service: p.name, project, image: p.image, ports: p.ports, files },
    result: `${p.name} added to compose project ${project} from ${p.image} and started${p.ports.length ? `, ports ${p.ports.join(', ')}` : ''}; ${files.length} file(s) written${files.length ? `: ${files.join(', ')}` : ''}. Later orders reach its container ${project}-${p.name}-1 once this agent's config lists it in targets`,
  };
}
