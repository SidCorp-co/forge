// The agent's own configuration, a JSON file on the ops machine (ISS-1847, REQ-126). It names which
// of a project's machines this host reaches and how, and which environment variable holds each key;
// it never holds a key's value. Core is told none of it: a command names a machine, and the agent
// finds the way here.
//
//   {
//     // one project per config and per agent; "dockerHost": "unix:///run/forge-docker-proxy/<project>.sock" is the
//     // default docker endpoint of its docker machines and Coolify shells (the filtering proxy, never the root socket)
//     "coreUrl": "https://forge-dev.example",
//     "pollSeconds": 5,
//     "projects": [{
//       "id": "<project uuid>",
//       "tokenEnv": "FORGE_INFRA_TOKEN_CATALOG",      // a token holding servers.command on the project
//       "servers": {
//         "catalog-stg": { "kind": "k8s", "environment": "stg", "targets": ["deployment/worker"],
//                          "kubeconfig": "/etc/forge-infra/catalog.kubeconfig", "namespace": "catalog",
//                          "backupDir": "/var/backups/forge-infra" },
//         "shared":      { "kind": "docker", "environment": "prod", "targets": ["catalog-api", "sso-api"],
//                          "services": { "catalog-cnw": { "targets": ["catalog-api"] }, "sso-main": { "targets": ["sso-api"] } } },
//         "hub-compose": { "kind": "docker", "environment": "dev", "targets": ["hub-api"], "scope": { "composeProject": "hub" } },
//                          // or "scope": { "label": "forge.project=hub" }: a target outside it is refused
//                          // "envDir": "/var/lib/forge-infra/env" keeps the environment and pinned version set through Forge
//         "hub-dev":     { "kind": "docker", "environment": "dev", "targets": ["hub-api"], "host": "unix:///var/run/docker.sock" },
//         "sso":         { "kind": "coolify", "environment": "prod", "targets": ["<application uuid>"],
//                          "url": "https://coolify.example", "tokenEnv": "COOLIFY_TOKEN_SSO" }
//                          // Coolify host: adds "shell": { "dockerHost": "unix:///var/run/docker.sock" }; the agent holds
//                          // the team token (by env NAME) and the docker socket, makes only calls on the listed application
//                          // uuids, and `exec` is docker exec into those applications' own containers
//       }
//     }]
//   }
//   // app_token grants of Coolify machines (deploy and logs of the named apps only) need no config key: the grantee calls core,
//   // which relays the call here (broker.mjs). A Coolify service lists its uuids under "services". Deploy uses the host's
//   // deploy-only Coolify token. Logs never touch Coolify's logs API (it needs read:sensitive): they are read from the declared
//   // app's own containers through the machine's "shell.dockerHost" (or this top-level "dockerHost"), so a machine that serves
//   // logs declares a "shell"; without one, or with no container found, a logs call is refused AGENT_BROKER_APP_CONTAINERS_UNKNOWN.
//   // The old top-level "broker": { listen, url } (a loopback listener and a handoff file) is refused at start: it no longer exists.
//
// A k8s machine reaches its cluster with the kubeconfig file named here (direct key), mode 0600 and
// owned by the agent's user; kubectl alone reads it. A machine without one is refused at start.
// "mode": "in_cluster" is the other way: the agent runs as a pod and kubectl uses its service
// account; such a machine names no kubeconfig and the agent refuses to run it outside a pod.
//
// A plain host (kind "host") runs status, logs and restart of the systemd units and docker containers
// its targets list (`systemd:<unit>`, `docker:<name>`, a bare name is a unit), reached by
//   "exec": { "mode": "local" }                                   // this agent runs on the host itself
//   "exec": { "mode": "ssh", "address": "sidcorpserver04", "login": "forge-ops",
//             "keyFile": "/etc/forge-infra/sidcorpserver04.key", "port": 22, "sudo": true }
// the key stays in that file; the host must already be in this machine's known_hosts.
//
// A docker or host machine (or one of its services) may list the operator's own commands, which an order
// names and never writes (ISS-1960, the deploy script and named reads of the tool Forge replaces):
//   "scripts": { "epod-deploy": { "argv": ["/opt/deploy/deploy.sh", "{version}"], "versioned": true } }
//   "reads":   { "migrate-status": { "argv": ["/srv/webauto/crm-migrate", "status"] } }
// `deploy { script, version? }` runs a script; `read { name }` runs a read at once. The first word is an
// absolute file, `{version}` is the one whole word an order may fill, and a docker machine's commands
// run on this agent's own host. A service's own table replaces the machine's for that service.
//
// A host or docker machine that takes SSH certificates adds
//   "ssh": { "caKeyFile": "/etc/forge-infra/ssh-ca", "principals": ["deploy"] }
// whose sshd trusts the CA's public half (TrustedUserCAKeys); the key stays in that file.

import { readFileSync } from 'node:fs';
import { dataReadsFault } from './data-reads.mjs';
import { heldSecretsFault } from './held-secrets.mjs';
import { commandTableFault } from './scripts.mjs';
import { SERVER_ENVIRONMENTS, SERVER_KINDS } from './vocabulary.mjs';

const fail = (where, what) => {
  throw new Error(`infra-agent config ${where}: ${what}`);
};

const SERVICE_NAME = /^[a-z0-9][a-z0-9-]*$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function checkScope(at, s) {
  const keys = isObject(s) ? Object.keys(s) : [];
  if (keys.length !== 1 || !['composeProject', 'label'].includes(keys[0])) fail(at, 'must be exactly one of { "composeProject": "<name>" } or { "label": "forge.project=<slug>" }');
  if (keys[0] === 'composeProject' && !(typeof s.composeProject === 'string' && /^[a-z0-9][a-z0-9_-]*$/.test(s.composeProject))) fail(`${at}.composeProject`, 'must be a compose project name');
  if (keys[0] === 'label' && !(typeof s.label === 'string' && /^forge\.project=[a-z0-9][a-z0-9-]*$/.test(s.label))) fail(`${at}.label`, 'must be forge.project=<project slug>');
}

function serviceScopeOf(at, kind, service) {
  if (kind !== 'docker') fail(`${at}.scope`, 'only a service of a docker machine is scoped by compose project or label');
  checkScope(`${at}.scope`, service.scope);
  const project = service.scope.composeProject;
  if (project && !service.targets.some((t) => t.startsWith(`${project}-`) || t.startsWith(`${project}_`))) {
    fail(`${at}.scope`, `compose project ${project} matches none of this service's targets (${service.targets.join(', ')}); compose names a container ${project}-<service>-<n>, so name the project the containers belong to`);
  }
}

function serverOf(where, name, raw) {
  if (!isObject(raw)) fail(where, 'must be an object');
  if (!SERVER_KINDS.includes(raw.kind)) fail(`${where}.kind`, `must be one of ${SERVER_KINDS.join(', ')}`);
  if (!SERVER_ENVIRONMENTS.includes(raw.environment)) {
    fail(`${where}.environment`, `must be one of ${SERVER_ENVIRONMENTS.join(', ')}`);
  }
  if (!raw.ssh && (!Array.isArray(raw.targets) || raw.targets.length === 0 || !raw.targets.every((t) => typeof t === 'string' && t))) {
    fail(`${where}.targets`, 'must list the containers, workloads or applications this agent may touch (at least one)');
  }
  if (raw.mode !== undefined && raw.kind !== 'k8s') fail(`${where}.mode`, 'only a k8s machine declares a mode');
  if (raw.kind === 'k8s') {
    if (raw.mode !== undefined && !['direct_key', 'in_cluster'].includes(raw.mode)) {
      fail(`${where}.mode`, 'must be direct_key (a kubeconfig on this host) or in_cluster (this agent runs as a pod in the cluster)');
    }
    if (typeof raw.namespace !== 'string') fail(`${where}.namespace`, 'a k8s machine needs its namespace');
    if (raw.mode === 'in_cluster') {
      if (raw.kubeconfig !== undefined || raw.context !== undefined) {
        fail(`${where}.kubeconfig`, 'an in_cluster machine reaches the API with the pod\'s service account and takes no kubeconfig or context; remove it, or declare the machine direct_key');
      }
    } else if (typeof raw.kubeconfig !== 'string' || !raw.kubeconfig.startsWith('/')) {
      fail(`${where}.kubeconfig`, 'a direct_key k8s machine names the absolute path of its kubeconfig file on this host; the file is read by kubectl only and its content is never put in the config (an in_cluster machine declares "mode": "in_cluster" and has none)');
    }
  }
  if (raw.shell !== undefined && raw.kind !== 'coolify') fail(`${where}.shell`, 'only a coolify machine opens shells through its host docker socket');
  if (raw.scope !== undefined) {
    if (raw.kind !== 'docker') fail(`${where}.scope`, 'only a docker machine is scoped by compose project or label');
    checkScope(`${where}.scope`, raw.scope);
  }
  if (raw.envDir !== undefined) {
    if (raw.kind !== 'docker') fail(`${where}.envDir`, 'only a docker machine keeps service environments and pinned versions in an envDir');
    if (typeof raw.envDir !== 'string' || !raw.envDir.startsWith('/')) fail(`${where}.envDir`, 'must be the absolute path of a directory on this host, owned by the agent\'s user');
  }
  if (raw.exec !== undefined) {
    const e = raw.exec;
    if (raw.kind !== 'host') fail(`${where}.exec`, 'only a host machine runs commands through exec; docker, k8s and coolify machines name their own endpoint (a docker machine\'s scripts and reads run on this agent\'s own host)');
    if (!isObject(e) || !['local', 'ssh'].includes(e.mode)) fail(`${where}.exec.mode`, 'must be "local" or "ssh"');
    if (e.mode === 'ssh') {
      if (typeof e.address !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(e.address)) fail(`${where}.exec.address`, 'must be the host name or address to ssh to');
      if (typeof e.login !== 'string' || !/^[a-z_][a-z0-9_-]{0,31}$/.test(e.login)) fail(`${where}.exec.login`, 'must be a lower-case unix login');
      if (e.login === 'root') fail(`${where}.exec.login`, 'root is not used for commands; use a named login with sudo');
      if (typeof e.keyFile !== 'string' || !e.keyFile.startsWith('/')) fail(`${where}.exec.keyFile`, 'must be the absolute path of the private key file on this host; the key is never put in the config');
      if (e.port !== undefined && !(Number.isInteger(e.port) && e.port >= 1 && e.port <= 65535)) fail(`${where}.exec.port`, 'must be a port number');
    }
    if (!Array.isArray(raw.targets) || raw.targets.length === 0) fail(`${where}.targets`, 'a host that runs commands lists the units and containers it may touch (at least one)');
  }
  for (const key of ['scripts', 'reads']) {
    if (raw[key] !== undefined && raw.kind !== 'docker' && raw.kind !== 'host') {
      fail(`${where}.${key}`, `only a docker or host machine runs the operator's ${key}`);
    }
    const fault = commandTableFault(raw[key], `${where}.${key}`, key === 'scripts');
    if (fault) fail(fault[0], fault[1]);
  }
  if (raw.kind === 'coolify') {
    if (typeof raw.url !== 'string') fail(`${where}.url`, 'a coolify machine needs its url');
    if (typeof raw.tokenEnv !== 'string') fail(`${where}.tokenEnv`, 'a coolify machine names the environment variable that holds its API token');
    if (!/^[A-Z_][A-Z0-9_]*$/.test(raw.tokenEnv)) fail(`${where}.tokenEnv`, 'must be the NAME of an environment variable (upper-case letters, digits, underscore), never the token itself');
    if (raw.shell !== undefined) {
      const sh = raw.shell;
      if (!isObject(sh) || Object.keys(sh).some((k) => k !== 'dockerHost' && k !== 'containerNames') || (sh.dockerHost !== undefined && !(typeof sh.dockerHost === 'string' && /^(unix|tcp|ssh):\/\//.test(sh.dockerHost)))) {
        fail(`${where}.shell`, 'a Coolify host that opens shells is { } or { "dockerHost": "unix:///var/run/docker.sock", "containerNames": ["<custom container name>"] }');
      }
      if (sh.containerNames !== undefined && !(Array.isArray(sh.containerNames) && sh.containerNames.every((n) => typeof n === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(n)))) {
        fail(`${where}.shell.containerNames`, 'lists exact container names (letters, digits, dot, dash, underscore) of applications whose container name is custom and carries the uuid only in its coolify.name label');
      }
      if (!raw.targets.every((t) => /^[A-Za-z0-9]{8,40}$/.test(t))) fail(`${where}.targets`, 'a Coolify host lists application uuids (letters and digits); a container name or a path is not one');
    }
  }
  if (raw.backupNetwork !== undefined) {
    const n = raw.backupNetwork;
    const at = `${where}.backupNetwork`;
    if (raw.kind !== 'coolify' || raw.shell === undefined) fail(at, 'only a Coolify host with a shell dumps a database over the network');
    if (!isObject(n) || Object.keys(n).some((k) => k !== 'dockerHost' && k !== 'images')) fail(at, 'is { "dockerHost": <endpoint>, "images": { "<server major>": "<image>@sha256:<digest>" } }');
    if (typeof n.dockerHost !== 'string' || !/^(unix|tcp|ssh):\/\//.test(n.dockerHost)) fail(`${at}.dockerHost`, 'names the docker endpoint that may run containers, unix://, tcp:// or ssh://');
    const pinned = isObject(n.images) ? Object.entries(n.images) : [];
    if (pinned.length === 0 || pinned.some(([major, ref]) => !/^[0-9]{2}$/.test(major) || typeof ref !== 'string' || !/^[a-z0-9][a-z0-9./_-]*(?::[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/.test(ref))) {
      fail(`${at}.images`, 'maps each server major (two digits) to a postgres client image pinned by digest, name@sha256:<64 hex>; a tag alone is not a pin');
    }
  }
  if (raw.dataReads !== undefined) {
    if (raw.kind !== 'k8s') fail(`${where}.dataReads`, 'only a k8s machine runs the typed data reads');
    if (raw.services !== undefined) fail(`${where}.dataReads`, 'a machine shared by services declares it on each service, so no service reads another\'s database');
    const fault = dataReadsFault(raw.dataReads, raw.targets);
    if (fault) fail(`${where}.dataReads`, fault);
  }
  if (raw.services !== undefined) {
    if (!isObject(raw.services) || Object.keys(raw.services).length === 0) {
      fail(`${where}.services`, 'a machine shared by services lists each as { "<service>": { "targets": [...] } }');
    }
    for (const [service, s] of Object.entries(raw.services)) {
      const at = `${where}.services.${service}`;
      if (!SERVICE_NAME.test(service)) fail(at, 'a service is named by its lower-case name in Forge: letters, digits and dashes');
      if (!isObject(s) || !Array.isArray(s.targets) || s.targets.length === 0 || !s.targets.every((t) => typeof t === 'string' && t)) {
        fail(`${at}.targets`, 'must list the targets this service may touch (at least one)');
      }
      for (const key of ['scripts', 'reads']) {
        if (s[key] !== undefined && raw.kind !== 'docker' && raw.kind !== 'host') fail(`${at}.${key}`, `only a docker or host machine runs the operator's ${key}`);
        const fault = commandTableFault(s[key], `${at}.${key}`, key === 'scripts');
        if (fault) fail(fault[0], fault[1]);
      }
      if (s.scope !== undefined) serviceScopeOf(at, raw.kind, s);
      if (s.dataReads !== undefined && raw.kind !== 'k8s') fail(`${at}.dataReads`, 'only a k8s machine runs the typed data reads');
      const readsFault = dataReadsFault(s.dataReads, s.targets);
      if (readsFault) fail(`${at}.dataReads`, readsFault);
      for (const t of s.targets) {
        if (!(raw.targets ?? []).includes(t)) fail(`${at}.targets`, `${t} is not one of the machine's targets (${(raw.targets ?? []).join(', ')})`);
      }
    }
  }
  if (raw.databases !== undefined) {
    if (raw.kind !== 'docker' || !isObject(raw.databases)) fail(`${where}.databases`, 'a docker machine lists the databases it may open as { "<name>": { "container": "<container>" } }');
    for (const [db, d] of Object.entries(raw.databases)) {
      if (!isObject(d) || typeof d.container !== 'string' || !d.container) fail(`${where}.databases.${db}.container`, 'must name the container that runs the database');
    }
  }
  if (raw.ssh !== undefined) {
    const ssh = raw.ssh;
    if (!isObject(ssh) || typeof ssh.caKeyFile !== 'string' || !ssh.caKeyFile.startsWith('/')) {
      fail(`${where}.ssh.caKeyFile`, 'must be the absolute path of the SSH CA private key on this host; the key stays in that file and is never put in the config');
    }
    if (!Array.isArray(ssh.principals) || ssh.principals.length === 0 || !ssh.principals.every((p) => typeof p === 'string' && /^[a-z_][a-z0-9_-]{0,31}$/.test(p))) {
      fail(`${where}.ssh.principals`, 'must list the logins this agent may certify on the machine, each a lower-case unix login (at least one)');
    }
    if (ssh.principals.includes('root')) fail(`${where}.ssh.principals`, 'root is not certified through Forge; certify a named login that may sudo');
  }
  for (const key of Object.keys(raw)) {
    if (/^(token|password|secret|key|apiKey)$/i.test(key)) {
      fail(`${where}.${key}`, 'holds a secret value; name the environment variable (…Env) that holds it instead');
    }
  }
  return { ...raw, targets: raw.targets ?? [], name };
}

/** A validated config; a wrong shape is refused naming the path and what is valid. */
export function parseConfig(raw) {
  if (!isObject(raw)) fail('', 'must be a JSON object');
  if (typeof raw.coreUrl !== 'string' || !/^https?:\/\//.test(raw.coreUrl)) fail('.coreUrl', 'must be the http(s) URL of core');
  if (!Array.isArray(raw.projects) || raw.projects.length === 0) fail('.projects', 'must list at least one project');
  const pollSeconds = raw.pollSeconds ?? 5;
  if (!Number.isInteger(pollSeconds) || pollSeconds < 1 || pollSeconds > 300) fail('.pollSeconds', 'must be a whole number from 1 to 300');
  if (raw.projects.length > 1) {
    const named = raw.projects.map((p) => (isObject(p) && typeof p.tokenEnv === 'string' ? p.tokenEnv : '?')).join(', ');
    fail('.projects', `AGENT_ONE_PROJECT_ONLY: this agent holds one project's identity, and the config names ${raw.projects.length} (tokens ${named}); give each project its own agent, unix user, token and config`);
  }
  let dockerHost;
  if (raw.dockerHost !== undefined) {
    if (typeof raw.dockerHost !== 'string' || !/^unix:\/\/\/[^\s]+$/.test(raw.dockerHost)) {
      fail('.dockerHost', 'must be the filtering proxy socket of this project, as unix:///absolute/path.sock');
    }
    dockerHost = raw.dockerHost;
  }
  if (raw.broker !== undefined) {
    fail('.broker', 'the deploy broker listener was removed: an app_token is relayed by core to this agent, which opens no port; delete the "broker" key');
  }
  const projects = raw.projects.map((p, i) => {
    const where = `.projects[${i}]`;
    if (!isObject(p) || !/^[0-9a-f-]{36}$/i.test(p.id ?? '')) fail(`${where}.id`, 'must be the project uuid');
    if (typeof p.tokenEnv !== 'string' || !p.tokenEnv) fail(`${where}.tokenEnv`, 'must name the environment variable that holds the token');
    if (!isObject(p.servers) || Object.keys(p.servers).length === 0) fail(`${where}.servers`, 'must declare at least one machine');
    const servers = Object.fromEntries(
      Object.entries(p.servers).map(([name, s]) => [name, withDockerHost(serverOf(`${where}.servers.${name}`, name, s), dockerHost)]),
    );
    const tokens = [p.tokenEnv, ...Object.values(servers).map((s) => s.tokenEnv).filter(Boolean)];
    for (const [name, s] of Object.entries(servers)) {
      const fault = heldSecretsFault(s, `${where}.servers.${name}`, tokens);
      if (fault) fail(fault[0], fault[1]);
    }
    return { id: p.id, tokenEnv: p.tokenEnv, servers };
  });
  return { coreUrl: raw.coreUrl.replace(/\/$/, ''), pollSeconds, projects, ...(dockerHost ? { dockerHost } : {}) };
}

/** The config's one docker endpoint is the default of a docker machine and of a Coolify shell that names none. */
function withDockerHost(server, dockerHost) {
  if (!dockerHost) return server;
  if (server.kind === 'docker' && !server.host) return { ...server, host: dockerHost };
  if (server.kind === 'coolify' && server.shell && !server.shell.dockerHost) return { ...server, shell: { ...server.shell, dockerHost } };
  return server;
}

/**
 * One agent holds one project's identity. Beside the config, the environment it starts with may hold no
 * other project's token: a shared env file is how one compromised process reaches every project.
 * Token variables are named FORGE_INFRA_TOKEN_<PROJECT>; the one the config names is the only one allowed.
 */
export function assertOneIdentity(config, env = process.env) {
  const own = config.projects[0].tokenEnv;
  const others = Object.keys(env).filter((k) => /^FORGE_INFRA_TOKEN_/.test(k) && k !== own && env[k]);
  if (others.length > 0) {
    fail('.projects', `AGENT_ONE_PROJECT_ONLY: the environment also holds ${others.join(', ')} beside ${own}; start this agent with its own project's env file only`);
  }
}

export function loadConfig(path) {
  return parseConfig(JSON.parse(readFileSync(path, 'utf8')));
}
