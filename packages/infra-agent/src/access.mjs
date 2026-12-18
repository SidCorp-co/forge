// Scoped access grants on the host (ISS-1847, REQ-126 BC-27, BC-28): core approved a grant and
// signed it; this mints the credential here, with the host's own admin access, writes it to a file
// only the grantee's account can read, and reports the credential's handle and that path, never its
// value. When the grant ends, the credential is dropped here. A credential value exists in this
// process and in that one file, and nowhere core, a log or a master can see.

import { randomBytes } from 'node:crypto';
import { chmodSync, chownSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { childEnv } from './exec.mjs';
import { AgentRefusal } from './params.mjs';
import { mintSshCert } from './ssh.mjs';
import { dropBrokerToken, issueBrokerToken } from './broker.mjs';
import { tailChars } from './scrub.mjs';

const DATABASE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/;
const ROLE = /^forge_ro_[a-f0-9]{8}$/;
const DEFAULT_HANDOFF = '/var/lib/forge-infra/handoff';

const q = (name) => `"${name}"`;

/** Where the grantee reads a minted credential, per machine config. */
export const handoffDirOf = (server) => server.handoffDir ?? DEFAULT_HANDOFF;

function databaseOf(server, name) {
  if (typeof name !== 'string' || !DATABASE.test(name)) {
    throw new AgentRefusal('AGENT_ACCESS_SCOPE_DENIED', 'the grant names no valid database');
  }
  const db = server.databases?.[name];
  if (!db) {
    throw new AgentRefusal(
      'AGENT_ACCESS_SCOPE_DENIED',
      `database ${name} is not one this agent was configured to open on ${server.name}`,
    );
  }
  return db;
}

async function psql(ctx, db, name, sql) {
  const extra = {};
  if (ctx.server.host) extra.DOCKER_HOST = ctx.server.host;
  const r = await ctx.run(
    'docker',
    ['exec', '-i', db.container, 'psql', '-U', db.admin ?? 'postgres', '-d', name, '-v', 'ON_ERROR_STOP=1', '-q'],
    { env: childEnv(extra), stdin: sql },
  );
  if (r.code !== 0) {
    throw new AgentRefusal('AGENT_COMMAND_FAILED', `psql in ${db.container} exited ${r.code}: ${r.stderr.trim()}`);
  }
}

async function mintDbReadonly(ctx) {
  const { grant, now } = ctx;
  const name = grant.scope?.database;
  const db = databaseOf(ctx.server, name);
  const role = `forge_ro_${randomBytes(4).toString('hex')}`;
  const password = randomBytes(24).toString('base64url');
  const until = grant.expiresAt;
  const sql = [
    `CREATE ROLE ${q(role)} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION VALID UNTIL '${until}';`,
    `ALTER ROLE ${q(role)} SET default_transaction_read_only = on;`,
    `GRANT CONNECT ON DATABASE ${q(name)} TO ${q(role)};`,
    `GRANT USAGE ON SCHEMA public TO ${q(role)};`,
    `GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${q(role)};`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${q(role)};`,
  ].join('\n');
  await psql(ctx, db, name, sql);
  const dir = handoffDirOf(ctx.server);
  const path = join(dir, `${role}.env`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o750 });
    writeFileSync(
      path,
      [
        `# Forge read-only access to ${name} on ${ctx.server.name}; ends ${until}`,
        ...(db.tunnel ? [`# port closed to the network: open the tunnel first: ${db.tunnel}`] : []),
        `PGHOST=${db.host ?? '127.0.0.1'}`,
        `PGPORT=${db.port ?? 5432}`,
        `PGDATABASE=${name}`,
        `PGUSER=${role}`,
        `PGPASSWORD=${password}`,
        '',
      ].join('\n'),
      { mode: 0o600 },
    );
    chmodSync(path, 0o600);
    if (Number.isInteger(ctx.server.handoffUid)) chownSync(path, ctx.server.handoffUid, ctx.server.handoffGid ?? -1);
  } catch (e) {
    await psql(ctx, db, name, `DROP OWNED BY ${q(role)};\nDROP ROLE ${q(role)};`).catch(() => {});
    throw new AgentRefusal('AGENT_ACCESS_HANDOFF_FAILED', `the credential could not be written to ${path}: ${e.message}`);
  }
  return {
    handle: role,
    handoffPath: path,
    secrets: [password],
    result: `read-only role ${role} on ${name}, ends ${until}; the grantee reads its connection file at ${path} on this host`,
  };
}

/**
 * An app_token on a Coolify machine is a broker credential, never the team token: it names the apps
 * and operations the broker will serve, and the grantee reads it from the handoff file.
 */
async function mintAppToken(ctx) {
  const { grant, server } = ctx;
  if (!ctx.broker) {
    throw new AgentRefusal(
      'AGENT_ACCESS_UNSUPPORTED',
      `this agent runs no deploy broker, so it mints no app_token on ${server.name}; add "broker": { "listen": "host:port", "url": "<where the grantee reaches it>" } to the agent config`,
    );
  }
  const issued = issueBrokerToken({ server, grant, projectId: ctx.projectId });
  const dir = handoffDirOf(server);
  const path = join(dir, `${issued.handle}.env`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o750 });
    writeFileSync(
      path,
      [
        `# Forge deploy broker token for ${issued.apps.join(', ')} on ${server.name} (${issued.operations.join(', ')}); ends ${grant.expiresAt}`,
        `FORGE_BROKER_URL=${ctx.broker.url}`,
        `FORGE_BROKER_TOKEN=${issued.token}`,
        '',
      ].join('\n'),
      { mode: 0o600 },
    );
    chmodSync(path, 0o600);
    if (Number.isInteger(server.handoffUid)) chownSync(path, server.handoffUid, server.handoffGid ?? -1);
  } catch (e) {
    dropBrokerToken(server, issued.handle);
    throw new AgentRefusal('AGENT_ACCESS_HANDOFF_FAILED', `the credential could not be written to ${path}: ${e.message}`);
  }
  return {
    handle: issued.handle,
    handoffPath: path,
    secrets: [issued.token, issued.token.split('.')[1]],
    result: `deploy broker access for ${issued.apps.join(', ')} (${issued.operations.join(', ')}), ends ${grant.expiresAt}; the grantee reads the handoff file at ${path} on this host`,
  };
}

/** Mints the credential a grant is for, or refuses by name. A value never leaves the returned `secrets`. */
export async function mintAccess(ctx) {
  const { grant } = ctx;
  if (grant.kind === 'db_readonly' && ctx.server.kind === 'docker') return mintDbReadonly(ctx);
  if (grant.kind === 'ssh_cert') return mintSshCert(ctx);
  if (grant.kind === 'app_token' && ctx.server.kind === 'coolify') return mintAppToken(ctx);
  throw new AgentRefusal('AGENT_ACCESS_UNSUPPORTED', `the agent mints no ${grant.kind} on a ${ctx.server.kind} machine`);
}

/** Drops the credential of an ended grant on the host: the role, what it owns, and its connection file. */
export async function dropAccess(ctx) {
  const { grant } = ctx;
  if (grant.kind === 'app_token' && ctx.server.kind === 'coolify') {
    dropBrokerToken(ctx.server, grant.handle);
    rmSync(join(handoffDirOf(ctx.server), `${grant.handle}.env`), { force: true });
    return { result: `dropped broker token ${grant.handle} and its handoff file; the broker refuses it from now on` };
  }
  if (grant.kind !== 'db_readonly') {
    throw new AgentRefusal('AGENT_ACCESS_UNSUPPORTED', `the agent minted no ${grant.kind}, so it drops none`);
  }
  if (!ROLE.test(grant.handle ?? '')) {
    throw new AgentRefusal('AGENT_ACCESS_SCOPE_DENIED', 'the handle is not a role this agent minted; it drops only its own');
  }
  const name = grant.scope?.database;
  const db = databaseOf(ctx.server, name);
  await psql(ctx, db, name, `DROP OWNED BY ${q(grant.handle)};\nDROP ROLE IF EXISTS ${q(grant.handle)};`);
  rmSync(join(handoffDirOf(ctx.server), `${grant.handle}.env`), { force: true });
  return { result: tailChars(`dropped role ${grant.handle} on ${name} and its connection file`, 500) };
}
