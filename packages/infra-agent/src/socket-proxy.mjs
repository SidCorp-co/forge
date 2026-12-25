// The allowlist of the filtering Docker socket proxy a shared host puts between an agent and the root
// socket (ISS-1875, REQ-132 BC-1, BC-2). The proxy is bought (wollomatic/socket-proxy), not built: it
// takes one path regex per HTTP method, so this file turns one project's config into those regexes and
// holds the same matcher the tests run against them. What it allows is exactly what docker.mjs and
// coolify.mjs send: container list, inspect and logs, image list, exec create and start, on the containers
// of the project's own targets. A path outside the list (create, volumes, build, another project's or
// any coolify-* container) matches none and the proxy answers 403.
//
// The regexes use only the subset RE2 (the proxy's engine) and JavaScript share, no backslash and no
// `$` or `%` beyond the anchors, so a systemd EnvironmentFile carries them unchanged.

const API = '(?:/v[0-9]+[.][0-9]+)?';
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const UUID = /^[A-Za-z0-9]{8,40}$/;
const STAMP = '[0-9]{8}T[0-9]{6}';
const EXEC_ID = '[0-9a-f]{64}';

const refuse = (what) => {
  throw new Error(`infra-agent socket proxy: ${what}`);
};

const escapeName = (s) => s.replace(/[.]/g, '[.]');

/** The container-name pattern of one target of a machine; a Coolify application matches its uuid-and-stamp names only; the proxy sees no labels, so a custom-named container is allowed only by the exact name its machine declares in shell.containerNames. */
function namePatternOf(kind, target) {
  if (kind === 'coolify') {
    if (!UUID.test(target)) refuse(`${target} is not a Coolify application uuid`);
    return [`${target}(?:-${STAMP})?(?:-[0-9]+)?`, `[a-z0-9][a-z0-9_.-]*-${target}-${STAMP}(?:-[0-9]+)?`];
  }
  const name = kind === 'host' ? /^docker:(.+)$/.exec(target)?.[1] : target;
  if (name === undefined) return [];
  if (!NAME.test(name)) refuse(`${target} is not a container name the proxy can match exactly`);
  return [escapeName(name)];
}

/** The path regexes of one project, per method, from the machines it declares. */
export function proxyRulesOf(project) {
  const names = [];
  for (const server of Object.values(project.servers)) {
    if (server.kind === 'k8s') continue;
    if (server.kind === 'coolify' && !server.shell) continue;
    for (const t of server.targets) names.push(...namePatternOf(server.kind, t));
    for (const n of server.kind === 'coolify' ? server.shell.containerNames ?? [] : []) names.push(...namePatternOf('docker', n));
  }
  if (names.length === 0) refuse('the project declares no container target, so there is nothing to allow');
  const own = `(?:${[...new Set(names)].join('|')})`;
  const join = (rs) => `^${API}(?:${rs.join('|')})$`;
  return {
    GET: join(['/_ping', '/version', '/containers/json', `/containers/${own}/json`, `/containers/${own}/logs`, '/images/json', `/exec/${EXEC_ID}/json`]),
    HEAD: join(['/_ping']),
    POST: join([`/containers/${own}/exec`, `/exec/${EXEC_ID}/start`, `/exec/${EXEC_ID}/resize`]),
  };
}

/** The proxy's environment file: one SP_ALLOW<METHOD> line per method, read by its unit. */
export function renderProxyEnv(project) {
  const r = proxyRulesOf(project);
  return `${Object.entries(r).map(([m, re]) => `SP_ALLOW${m}=${re}`).join('\n')}\n`;
}

/** Whether the proxy lets `method path` through, given the env lines it was started with; a method with no line allows nothing. */
export function proxyAllows(envText, method, path) {
  const line = envText.split('\n').find((l) => l.startsWith(`SP_ALLOW${method.toUpperCase()}=`));
  if (!line) return false;
  return new RegExp(line.slice(line.indexOf('=') + 1)).test(path);
}
