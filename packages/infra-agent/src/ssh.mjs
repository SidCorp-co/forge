// SSH certificates (ISS-1847, REQ-126 BC-18): the CA key is a file on this host and nowhere else.
// Core passes along the grantee's PUBLIC key and the login it is for; this signs them with
// `ssh-keygen -s`, valid until the grant's end (never beyond one hour from now), for that one login,
// with every permission but a terminal cleared, and reports the certificate, which is public. The
// machine's sshd trusts the CA (`TrustedUserCAKeys`), so after the certificate's end it refuses it on
// its own: nothing here has to run again for the access to end. Core never sees the CA key.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRefusal } from './params.mjs';

const MAX_MS = 60 * 60 * 1000;
const SKEW_MS = 60 * 1000;
const PUBLIC_KEY = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]+={0,3}$/;
const PRINCIPAL = /^[a-z_][a-z0-9_-]{0,31}$/;

/** `YYYYMMDDHHMMSSZ`, the UTC form `ssh-keygen -V` reads. */
const stamp = (d) => `${d.toISOString().slice(0, 19).replace(/[-:T]/g, '')}Z`;

/** The CA's configuration of one machine, or a refusal naming what the host's config lacks. */
function caOf(server) {
  const ssh = server.ssh;
  if (!ssh?.caKeyFile || !Array.isArray(ssh.principals) || ssh.principals.length === 0) {
    throw new AgentRefusal(
      'AGENT_SSH_NOT_CONFIGURED',
      `${server.name} lists no ssh CA on this agent's host; its config needs { "ssh": { "caKeyFile": "<path of the CA private key on this host>", "principals": ["<login>"] } }`,
    );
  }
  return ssh;
}

/** Signs the grant's public key; returns the certificate line and its public handle. */
export async function mintSshCert(ctx) {
  const { grant, server } = ctx;
  const ssh = caOf(server);
  const { publicKey, principal } = grant.scope ?? {};
  const keyLine = typeof publicKey === 'string' ? publicKey.trim().split(/\s+/).slice(0, 2).join(' ') : '';
  if (!PUBLIC_KEY.test(keyLine)) {
    throw new AgentRefusal('AGENT_ACCESS_SCOPE_DENIED', 'the grant carries no valid one-line public key');
  }
  if (typeof principal !== 'string' || !PRINCIPAL.test(principal)) {
    throw new AgentRefusal('AGENT_ACCESS_SCOPE_DENIED', 'the grant names no valid login');
  }
  if (!ssh.principals.includes(principal)) {
    throw new AgentRefusal(
      'AGENT_SSH_PRINCIPAL_DENIED',
      `login ${principal} is not one this agent was configured to certify on ${server.name} (${ssh.principals.join(', ')})`,
    );
  }
  const now = ctx.now();
  const end = new Date(Math.min(Date.parse(grant.expiresAt), now.getTime() + MAX_MS));
  if (!(end.getTime() > now.getTime())) {
    throw new AgentRefusal('AGENT_SSH_EXPIRED', `the grant ended at ${grant.expiresAt}, before this agent could sign it`);
  }
  const start = new Date(now.getTime() - SKEW_MS);
  const keyId = `forge-${grant.id}`;
  const serial = BigInt(`0x${grant.id.replace(/-/g, '').slice(0, 15)}`).toString();
  const dir = mkdtempSync(join(tmpdir(), 'forge-ssh-'));
  try {
    writeFileSync(join(dir, 'key.pub'), `${keyLine}\n`, { mode: 0o600 });
    const r = await ctx.run(
      'ssh-keygen',
      ['-q', '-s', ssh.caKeyFile, '-I', keyId, '-n', principal, '-V', `${stamp(start)}:${stamp(end)}`, '-z', serial, '-O', 'clear', '-O', 'permit-pty', join(dir, 'key.pub')],
      { cwd: dir },
    );
    if (r.code !== 0) {
      throw new AgentRefusal('AGENT_COMMAND_FAILED', `ssh-keygen exited ${r.code}: ${r.stderr.trim().slice(0, 300)}`);
    }
    const certificate = readFileSync(join(dir, 'key-cert.pub'), 'utf8').trim();
    return {
      handle: keyId,
      certificate,
      result: `ssh certificate ${keyId} for login ${principal} on ${server.name}, valid until ${end.toISOString()}; sshd refuses it after that`,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
