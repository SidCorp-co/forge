// The containers of a Coolify application on its host (ISS-1847, REQ-126 BC-4, BC-28): found by the uuid in
// their name, never taken from a caller. Shared by the executor and the log reader, so neither imports the other.

import { childEnv } from './exec.mjs';
import { AgentRefusal } from './params.mjs';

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

