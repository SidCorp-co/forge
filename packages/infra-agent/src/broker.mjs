// The scoped deploy broker of a Coolify machine (ISS-1950 under ISS-1847, REQ-126 BC-28). A Coolify
// API token reaches every application of its team and cannot be narrowed, so the agent keeps that
// token and never hands it out. An `app_token` grant is instead a Forge-issued credential minted
// here: a random secret whose hash, apps and operations are kept in a record only this agent reads.
// The grantee calls this broker with the secret; every call is checked against the record before
// the host's own Coolify executor runs, and anything the grant does not name is refused by name.
//
//   POST /v1/apps/<app>/deploy        deploy of a named app
//   GET  /v1/apps/<app>/logs?tail=N   logs of a named app
//
// Any other verb on an app (set_env, restart, ...) is refused AGENT_BROKER_OPERATION_DENIED; an app
// outside the grant, AGENT_BROKER_APP_DENIED. A secret exists in the one handoff file the grantee
// reads and in this process while it is minted, nowhere else; the record holds only its hash.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { coolifyActions } from './coolify.mjs';
import { AgentRefusal } from './params.mjs';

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
      const tail = url.searchParams.get('tail');
      const results = [];
      for (const uuid of uuidsOfApp(rec.machine, app)) {
        const params = { target: uuid, ...(verb === 'logs' && tail !== null ? { tail: Number(tail) } : {}) };
        const out = await coolifyActions[verb]({ server: rec.machine, env, params, fetch: fetchImpl, now });
        results.push(out.result);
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
