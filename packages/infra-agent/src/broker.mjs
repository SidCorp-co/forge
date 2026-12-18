// The scoped deploy broker of a Coolify machine (ISS-1950 under ISS-1847, REQ-126 BC-28). A Coolify
// API token reaches every application of its team and cannot be narrowed, so the agent keeps that
// token and never hands it out. An `app_token` grant is instead a Forge-issued credential minted
// here: a random secret whose hash, apps and operations are kept in a record only this agent reads.
// The grantee calls this broker with the secret; every call is checked against the record before
// the host's own Coolify executor runs, and anything the grant does not name is refused by name.
//
//   POST /v1/apps/<app>/deploy        deploy of a named app
//   GET  /v1/apps/<app>/logs?tail=N   logs of a named app (1..500 lines, default 100)
//
// Deploy goes through Coolify's API with the host's deploy-only token. Logs do not: Coolify's logs API
// needs `read:sensitive`, which would let one host token read every app's environment on the team, so
// the token is never widened. The broker reads the app's own containers through the machine's docker
// endpoint (`shell.dockerHost`, the read-only socket proxy) with GET /containers/<name>/logs, finding them the
// way `exec` does (coolify.mjs appContainers: name carries the app uuid, label coolify.type=application).
// An app whose containers cannot be found is refused AGENT_BROKER_APP_CONTAINERS_UNKNOWN; there is no
// fallback to another container, to the docker CLI or to the Coolify logs API. The CLI is not used for the read
// because it resolves a name to an id and asks for /containers/<id>/logs, which the proxy allows by name only. Output is scrubbed and tail-limited.
//
// Any other verb on an app (set_env, restart, ...) is refused AGENT_BROKER_OPERATION_DENIED; an app
// outside the grant, AGENT_BROKER_APP_DENIED. A secret exists in the one handoff file the grantee
// reads and in this process while it is minted, nowhere else; the record holds only its hash.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, request as httpRequest } from 'node:http';
import { appContainers, coolifyActions } from './coolify.mjs';
import { runFile } from './exec.mjs';
import { AgentRefusal } from './params.mjs';
import { scrub, tailChars } from './scrub.mjs';

export const BROKER_OPERATIONS = ['deploy', 'logs'];
export const HANDLE = /^forge_at_[a-f0-9]{16}$/;
const DEFAULT_BROKER_DIR = '/var/lib/forge-infra/broker';
const APP = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export const brokerDirOf = (server) => server.brokerDir ?? DEFAULT_BROKER_DIR;
const sha = (s) => createHash('sha256').update(s).digest();

/** The Coolify application uuids a granted app name stands for on this machine, or a refusal naming it. */
export function uuidsOfApp(server, app) {
  const targets = server.services?.[app]?.targets ?? (server.targets.includes(app) ? [app] : null);
  if (!targets) {
    throw new AgentRefusal(
      'AGENT_ACCESS_SCOPE_DENIED',
      `app ${app} is neither a service nor a target this agent was configured to serve on ${server.name}, so no token can be minted for it`,
    );
  }
  return targets;
}

/** Writes the broker record of one grant: the hash of its secret, its apps and operations, its end. Returns the token. */
export function issueBrokerToken({ server, grant, projectId }) {
  const apps = grant.scope?.apps;
  const operations = grant.scope?.operations ?? BROKER_OPERATIONS;
  if (!Array.isArray(apps) || apps.length === 0 || !apps.every((a) => typeof a === 'string' && APP.test(a))) {
    throw new AgentRefusal('AGENT_ACCESS_SCOPE_DENIED', 'the grant names no valid apps');
  }
  const beyond = operations.find((o) => !BROKER_OPERATIONS.includes(o));
  if (beyond !== undefined) {
    throw new AgentRefusal('AGENT_ACCESS_SCOPE_DENIED', `operation ${String(beyond)} is out of scope; an app_token deploys and reads logs, nothing else`);
  }
  for (const app of apps) uuidsOfApp(server, app);
  const handle = `forge_at_${randomBytes(8).toString('hex')}`;
  const secret = randomBytes(24).toString('base64url');
  const dir = brokerDirOf(server);
  const path = join(dir, `${handle}.json`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(
      path,
      JSON.stringify({ handle, hash: sha(secret).toString('hex'), server: server.name, projectId, apps, operations, expiresAt: grant.expiresAt }),
      { mode: 0o600 },
    );
    chmodSync(path, 0o600);
  } catch (e) {
    throw new AgentRefusal('AGENT_ACCESS_HANDOFF_FAILED', `the broker record could not be written to ${path}: ${e.message}`);
  }
  return { handle, token: `${handle}.${secret}`, apps, operations };
}

/** Ends a grant here: its record goes, and the secret stops working at once. */
export function dropBrokerToken(server, handle) {
  if (!HANDLE.test(handle ?? '')) {
    throw new AgentRefusal('AGENT_ACCESS_SCOPE_DENIED', 'the handle is not a broker token this agent minted; it drops only its own');
  }
  rmSync(join(brokerDirOf(server), `${handle}.json`), { force: true });
}

const LOG_CHARS = 3800;

/** Where the docker endpoint of `dockerHost` is: a unix socket path, or a tcp host and port. */
function dockerEndpoint(dockerHost) {
  const host = dockerHost || 'unix:///var/run/docker.sock';
  const unix = /^unix:\/\/(\/.+)$/.exec(host);
  if (unix) return { socketPath: unix[1] };
  const tcp = /^tcp:\/\/([^/:]+|\[[0-9a-f:]+\]):(\d{1,5})\/?$/i.exec(host);
  if (tcp) return { hostname: tcp[1].replace(/^\[|\]$/g, ''), port: Number(tcp[2]) };
  throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `the docker endpoint ${scrub(host)} is not unix:///<path> or tcp://<host>:<port>, so the broker cannot read container logs from it`);
}

/** GET `path` on the docker endpoint; resolves `{ status, body }` with the body as a Buffer. */
function dockerGet(dockerHost, path, timeoutMs = 30_000) {
  const endpoint = dockerEndpoint(dockerHost);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ ...endpoint, path, method: 'GET', timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`no answer within ${timeoutMs} ms`)));
    req.on('error', reject);
    req.end();
  });
}

/** Docker's logs stream: 8-byte frames (stream, 0, 0, 0, size as uint32 BE) and the payload; a TTY container sends raw text. */
function demuxLogs(buf) {
  const out = [];
  let at = 0;
  while (at < buf.length) {
    if (buf.length - at < 8 || buf[at] > 2 || buf[at + 1] || buf[at + 2] || buf[at + 3]) return buf.toString('utf8');
    const end = at + 8 + buf.readUInt32BE(at + 4);
    if (end > buf.length) return buf.toString('utf8');
    out.push(buf.subarray(at + 8, end));
    at = end;
  }
  return Buffer.concat(out).toString('utf8');
}

/** Logs of the declared app's own containers, from the host's docker endpoint; refuses by name when none can be mapped. */
async function containerLogs({ server, uuid, tail, run, env }) {
  if (!server.shell) {
    throw new AgentRefusal(
      'AGENT_BROKER_APP_CONTAINERS_UNKNOWN',
      `${server.name} declares no "shell" (the docker endpoint of its host), so the containers of application ${uuid} cannot be found and its logs are not served; the Coolify logs API is not used for it`,
    );
  }
  const containers = await appContainers({ server, run }, uuid);
  if (containers.length === 0) {
    throw new AgentRefusal('AGENT_BROKER_APP_CONTAINERS_UNKNOWN', `application ${uuid} has no running container on ${server.name} named for its uuid with label coolify.type=application, so there are no logs to read`);
  }
  const parts = [];
  for (const c of containers) {
    let r;
    try {
      r = await dockerGet(server.shell.dockerHost, `/containers/${encodeURIComponent(c.name)}/logs?stdout=1&stderr=1&tail=${tail}`);
    } catch (e) {
      if (e instanceof AgentRefusal) throw e;
      throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `the docker endpoint could not be asked for the logs of ${c.name}: ${scrub(String(e?.message ?? e)).slice(0, 300)}`);
    }
    if (r.status !== 200) {
      throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `docker answered ${r.status} for the logs of ${c.name}: ${scrub(r.body.toString('utf8').trim()).slice(0, 300)}`);
    }
    const text = demuxLogs(r.body).trimEnd();
    parts.push(containers.length > 1 ? `== ${c.name} ==\n${text}` : text);
  }
  return tailChars(scrub(parts.join('\n') || '(no log lines)', [env[server.tokenEnv]]), LOG_CHARS);
}

const deny = (status, code, detail) => ({ status, body: { code, detail: `${code}: ${detail}` } });

function recordOf(server, token, now) {
  const [handle, secret] = String(token ?? '').split('.');
  if (!HANDLE.test(handle ?? '') || !secret) throw new AgentRefusal('AGENT_BROKER_TOKEN_INVALID', 'the bearer is not a token this broker issued');
  let rec;
  try {
    rec = JSON.parse(readFileSync(join(brokerDirOf(server), `${handle}.json`), 'utf8'));
  } catch {
    throw new AgentRefusal('AGENT_BROKER_TOKEN_REVOKED', `token ${handle} is revoked or was never issued by this broker`);
  }
  const want = Buffer.from(rec.hash, 'hex');
  const got = sha(secret);
  if (want.length !== got.length || !timingSafeEqual(want, got)) {
    throw new AgentRefusal('AGENT_BROKER_TOKEN_INVALID', 'the bearer is not a token this broker issued');
  }
  if (new Date(rec.expiresAt).getTime() <= now().getTime()) {
    throw new AgentRefusal('AGENT_BROKER_TOKEN_EXPIRED', `token ${handle} ended ${rec.expiresAt}`);
  }
  return rec;
}

/**
 * The broker's handler: `(method, url, bearer) -> { status, body }`. The token's own record names the
 * machine, so the machine is found from the config, never from the request.
 */
export function createBroker(config, deps = {}) {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const run = deps.run ?? runFile;
  const project = config.projects[0];

  return async function handle(method, rawUrl, bearer) {
    try {
      const url = new URL(rawUrl, 'http://broker');
      const m = /^\/v1\/apps\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (!m) throw new AgentRefusal('AGENT_BROKER_CALL_UNKNOWN', `${method} ${url.pathname} is not a broker call; they are POST /v1/apps/<app>/deploy and GET /v1/apps/<app>/logs`);
      const [app, verb] = [decodeURIComponent(m[1]), m[2]];
      let rec;
      for (const server of Object.values(project.servers)) {
        if (server.kind !== 'coolify') continue;
        try {
          rec = recordOf(server, bearer, now);
          if (rec.server === server.name) {
            rec.machine = server;
            break;
          }
          rec = undefined;
        } catch (e) {
          if (e.code !== 'AGENT_BROKER_TOKEN_REVOKED') throw e;
        }
      }
      if (!rec) throw new AgentRefusal('AGENT_BROKER_TOKEN_REVOKED', 'the token is revoked or was never issued by this broker');
      if (!rec.apps.includes(app)) {
        throw new AgentRefusal('AGENT_BROKER_APP_DENIED', `token ${rec.handle} is for ${rec.apps.join(', ')} on ${rec.server}, not ${app}`);
      }
      if (!rec.operations.includes(verb)) {
        throw new AgentRefusal('AGENT_BROKER_OPERATION_DENIED', `token ${rec.handle} may ${rec.operations.join(' and ')}; ${verb} is not one of them, and the broker does nothing else`);
      }
      const wantMethod = verb === 'deploy' ? 'POST' : 'GET';
      if (method !== wantMethod) throw new AgentRefusal('AGENT_BROKER_CALL_UNKNOWN', `${verb} is a ${wantMethod} call`);
      const rawTail = url.searchParams.get('tail');
      const tail = rawTail === null ? 100 : Number(rawTail);
      if (verb === 'logs' && !(Number.isInteger(tail) && tail >= 1 && tail <= 500)) {
        throw new AgentRefusal('AGENT_BROKER_TAIL_INVALID', `tail must be a whole number from 1 to 500, got ${rawTail}`);
      }
      const results = [];
      for (const uuid of uuidsOfApp(rec.machine, app)) {
        if (verb === 'logs') {
          results.push(await containerLogs({ server: rec.machine, uuid, tail, run, env }));
        } else {
          const out = await coolifyActions.deploy({ server: rec.machine, env, params: { target: uuid }, fetch: fetchImpl, now });
          results.push(out.result);
        }
      }
      log(`broker ${rec.handle} ${verb} ${app}`);
      return { status: 200, body: { ok: true, result: results.join('\n') } };
    } catch (e) {
      if (e instanceof AgentRefusal) {
        log(`broker refused: ${e.message}`);
        const status = e.code.startsWith('AGENT_BROKER_TOKEN') ? 401 : /DENIED$/.test(e.code) ? 403 : /UNKNOWN$/.test(e.code) ? 404 : 400;
        return deny(status, e.code, e.detail);
      }
      return deny(502, 'AGENT_BROKER_ERROR', String(e?.message ?? e));
    }
  };
}

/** Starts the HTTP listener for the handler on `broker.listen` ("host:port"). */
export function listenBroker(config, handler, log = () => {}) {
  const [host, port] = config.broker.listen.split(/:(?=[0-9]+$)/);
  const server = createServer(async (req, res) => {
    const auth = req.headers.authorization ?? '';
    const out = await handler(req.method, req.url ?? '/', auth.startsWith('Bearer ') ? auth.slice(7) : '');
    res.writeHead(out.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out.body));
  });
  server.listen(Number(port), host, () => log(`broker listening on ${config.broker.listen}`));
  return server;
}
