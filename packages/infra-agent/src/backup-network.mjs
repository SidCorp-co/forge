// A database the app reaches over the network (ISS-1847, REQ-126 BC-9): its container holds no pg_dump,
// so the dump runs from a pinned postgres client image on the app's own network, handed the app's
// DATABASE_URL. The URL is read in place from the container's environment, travels only in the
// environment of the docker client and of the client container, and is never in an argv, a result, a
// log or a file. The client's major version is the server's, read from the server, because pg_dump
// refuses a server newer than itself and a dump taken by a newer client may not restore on an older one.

import { childEnv } from './exec.mjs';
import { AgentRefusal } from './params.mjs';
import { scrub } from './scrub.mjs';

const URL_VARIABLE = 'DATABASE_URL';

/** The `{ dockerHost, images }` a machine declares for network dumps, or a refusal naming what to declare. */
export function networkDumpOf(server) {
  const n = server.backupNetwork;
  if (!n) {
    throw new AgentRefusal(
      'AGENT_BACKUP_NETWORK_UNDECLARED',
      `${server.name} declares no backupNetwork, so a database the app reaches over the network cannot be dumped: it needs "backupNetwork": { "dockerHost": <an endpoint that may run containers>, "images": { "<server major>": "<postgres client image pinned by digest>" } }; the filtering proxy of the app's own docker endpoint allows no container to be created`,
    );
  }
  return n;
}

/** The value of DATABASE_URL in the container's environment, read in place and returned to nobody but the caller. */
async function databaseUrlOf(ctx, container, env) {
  const r = await ctx.run('docker', ['inspect', '--format', '{{range .Config.Env}}{{println .}}{{end}}', container], { env });
  if (r.code !== 0) throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `docker could not inspect ${container}: ${scrub(r.stderr.trim())}`);
  const line = r.stdout.split('\n').find((l) => l.startsWith(`${URL_VARIABLE}=`));
  const url = line?.slice(URL_VARIABLE.length + 1) ?? '';
  if (!url) throw new AgentRefusal('AGENT_BACKUP_DATABASE_URL_MISSING', `${container} has no ${URL_VARIABLE} in its environment, so the database it reaches is not known`);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  if (!parsed || !/^postgres(?:ql)?:$/.test(parsed.protocol)) {
    throw new AgentRefusal('AGENT_BACKUP_DATABASE_URL_UNSUPPORTED', `the ${URL_VARIABLE} of ${container} is not a postgres:// or postgresql:// URL; only a Postgres database is dumped`);
  }
  const secrets = [url, parsed.password, decodeURIComponent(parsed.password)].filter(Boolean);
  return { url, db: decodeURIComponent(parsed.pathname.replace(/^\//, '')), secrets };
}

const clientArgs = (name, image) => ['run', '--rm', '--network', `container:${name}`, '-e', URL_VARIABLE, '--entrypoint', 'sh', image, '-c'];

/**
 * The dump and read-back commands for `container`'s database, and the values to scrub from what a
 * failure says. `db` is the database the order names; it must be the one the app's URL names.
 */
export async function networkDump(ctx, container, db, dockerEnv) {
  const net = networkDumpOf(ctx.server);
  const { url, db: urlDb, secrets } = await databaseUrlOf(ctx, container, dockerEnv);
  if (urlDb !== db) {
    throw new AgentRefusal('AGENT_BACKUP_DB_MISMATCH', `the order names database ${db} but the app's ${URL_VARIABLE} names ${urlDb}; the dump is of the app's own database, so name that one`);
  }
  const majors = Object.keys(net.images).map(Number).sort((a, b) => b - a);
  const withUrl = childEnv({ DOCKER_HOST: net.dockerHost, [URL_VARIABLE]: url });
  const probeImage = net.images[String(majors[0])];
  const asked = await ctx.run(
    'docker',
    [...clientArgs(container, probeImage), 'exec psql "$DATABASE_URL" -Atc "show server_version_num"'],
    { env: withUrl, timeoutMs: 120_000 },
  );
  const num = Number(asked.stdout.trim());
  if (asked.code !== 0 || !Number.isInteger(num) || num < 90000) {
    throw new AgentRefusal('AGENT_BACKUP_SERVER_UNREADABLE', `the database server's version could not be read from ${container}'s network (exit ${asked.code}): ${scrub(asked.stderr.trim() || asked.stdout.trim() || 'no message', secrets)}`);
  }
  const major = Math.floor(num / 10000);
  const image = net.images[String(major)];
  if (!image) {
    throw new AgentRefusal('AGENT_PG_CLIENT_IMAGE_UNPINNED', `the database server is PostgreSQL ${major} and backupNetwork.images pins only ${majors.join(', ')}; pin a postgres ${major} client image by digest, a different major is never used in its place`);
  }
  return {
    dump: { file: 'docker', args: [...clientArgs(container, image), 'exec pg_dump -Fc "$DATABASE_URL"'], env: withUrl },
    execStdin: { file: 'docker', env: childEnv({ DOCKER_HOST: net.dockerHost }), args: ['run', '--rm', '-i', image] },
    secrets,
    major,
  };
}
