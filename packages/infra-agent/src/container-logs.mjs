// A Coolify application's logs from its own containers, over the machine's docker endpoint (`shell.dockerHost`,
// the read-only socket proxy) by container name (ISS-1847, REQ-126 BC-4, BC-28). Coolify's logs API needs
// `read:sensitive`, a credential that reads every app's settings on the team, so no read here goes through it
// and none falls back to it. Output is scrubbed and tail-limited.

import { request as httpRequest } from 'node:http';
import { appContainers } from './coolify-containers.mjs';
import { AgentRefusal } from './params.mjs';
import { scrub, tailChars } from './scrub.mjs';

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
export async function containerLogs({ server, uuid, tail, run, env }) {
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

