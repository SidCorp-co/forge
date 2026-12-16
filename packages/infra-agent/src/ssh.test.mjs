// @direct-test-of packages/infra-agent/src/ssh.mjs
// @direct-test-of packages/infra-agent/src/access.mjs
// @direct-test-of packages/infra-agent/src/config.mjs
// @gate-input whole-tree
//
// SSH certificates (ISS-1847, REQ-126 BC-18) against the real ssh-keygen and a real sshd on loopback:
// the agent signs a public key core passed with the CA key on this host, the certificate lasts until
// the grant's end, and after it sshd refuses it. The two real-tool groups fail by name on a machine
// without those programs, never skip. It starts ssh-keygen and sshd, which the whole-tree guard counts as a
// listing of the root, hence the gate-input line.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgent } from './agent.mjs';
import { parseConfig } from './config.mjs';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const GRANT = '44444444-4444-4444-8444-444444444444';
const SSHD = '/usr/sbin/sshd';
const has = (bin) => spawnSync(bin, ['-V'], { stdio: 'ignore', cwd: tmpdir() }).error === undefined;
const haveKeygen = has('ssh-keygen');
const haveSshd = haveKeygen && existsSync(SSHD);

/** The real programs are the proof; a machine without them fails here by name rather than skipping the proof. */
const needs = (present, what) => {
  if (!present) throw new Error(`this test signs and connects with the real ${what}, which this machine lacks; install openssh-client and openssh-server`);
};

const dirs = [];
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), 'ssh-proof-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const keygen = (path, comment = 'test') => {
  const r = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', path], { cwd: dirname(path) });
  if (r.status !== 0) throw new Error(`ssh-keygen: ${r.stderr}`);
};

const configOf = (ssh, over = {}) =>
  parseConfig(
    {
    coreUrl: 'https://core.test',
    projects: [{ id: PROJECT, tokenEnv: 'T', servers: { bastion: { kind: 'host', environment: 'prod', ...(ssh ? { ssh } : { targets: ['x'] }), ...over } } }] },
  );

/** A core that lists one approved ssh_cert grant, claims it and records every report. */
function fakeCore(grant) {
  const reports = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (!u.pathname.includes('/servers/access-grants')) return new Response(JSON.stringify({ commands: [] }), { status: 200 });
    const path = u.pathname.split('/servers/access-grants')[1];
    if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ grants: u.search === '?state=approved' ? [grant] : [] }), { status: 200 });
    if (path.endsWith('/claim')) return new Response(JSON.stringify({ ok: true, grant, signature: 'ef'.repeat(32) }), { status: 200 });
    reports.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  return { fetch, reports };
}

const grantOf = (publicKey, over = {}) => ({
  id: GRANT,
  server: 'bastion',
  environment: 'prod',
  kind: 'ssh_cert',
  scope: { publicKey, principal: 'deploy' },
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  ...over,
});

async function issue(config, grant, deps = {}) {
  const core = fakeCore(grant);
  await createAgent(config, { env: { T: 'tok' }, fetch: core.fetch, ...deps }).tick();
  return core.reports[0];
}

describe('what the agent refuses to sign, before any process starts', () => {
  const never = () => {
    const calls = [];
    return { calls, run: async (...a) => (calls.push(a), { code: 0, stdout: '', stderr: '' }) };
  };
  const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOZk0yZBOmdzzmPDVsqYDDabcdefghijklmnopqrstu';

  it('a login outside the host config list is refused by name', async () => {
    const spy = never();
    const report = await issue(configOf({ caKeyFile: '/etc/ca', principals: ['ops'] }), grantOf(key), { run: spy.run });
    expect(report.ok).toBe(false);
    expect(report.result).toContain('AGENT_SSH_PRINCIPAL_DENIED');
    expect(spy.calls).toEqual([]);
  });

  it('a machine with no CA on this host says what its config needs', async () => {
    const spy = never();
    const report = await issue(configOf(undefined), grantOf(key), { run: spy.run });
    expect(report.result).toContain('AGENT_SSH_NOT_CONFIGURED');
    expect(spy.calls).toEqual([]);
  });

  it('a grant that already ended is not signed', async () => {
    const spy = never();
    const report = await issue(configOf({ caKeyFile: '/etc/ca', principals: ['deploy'] }), grantOf(key, { expiresAt: new Date(Date.now() - 1000).toISOString() }), { run: spy.run });
    expect(report.result).toContain('AGENT_SSH_EXPIRED');
    expect(spy.calls).toEqual([]);
  });

  it('a config that certifies root, or names the CA key by a relative path, is refused', () => {
    expect(() => configOf({ caKeyFile: '/etc/ca', principals: ['root'] })).toThrow(/root is not certified/);
    expect(() => configOf({ caKeyFile: 'ca', principals: ['deploy'] })).toThrow(/absolute path/);
  });
});

describe('the certificate is signed by the CA key on this host', () => {
  beforeAll(() => needs(haveKeygen, 'ssh-keygen'));

  it('names the login, the grant, one hour at most and no forwarding, and the report carries no private key', async () => {
    const d = scratch();
    keygen(join(d, 'ca'), 'ca');
    keygen(join(d, 'user'), 'person');
    const pub = readFileSync(join(d, 'user.pub'), 'utf8').trim();
    const longAsk = new Date(Date.now() + 5 * 3_600_000).toISOString();
    const report = await issue(configOf({ caKeyFile: join(d, 'ca'), principals: ['deploy'] }), grantOf(pub, { expiresAt: longAsk }));
    expect(report.ok, report.result).toBe(true);
    expect(report.handle).toBe(`forge-${GRANT}`);
    expect(report.certificate).toMatch(/^ssh-ed25519-cert-v01@openssh\.com /);
    expect(JSON.stringify(report)).not.toContain('PRIVATE KEY');
    writeFileSync(join(d, 'user-cert.pub'), `${report.certificate}\n`);
    const shown = spawnSync('ssh-keygen', ['-L', '-f', join(d, 'user-cert.pub')], { cwd: d }).stdout.toString();
    expect(shown).toContain(`Key ID: "forge-${GRANT}"`);
    expect(shown).toMatch(/Principals:\s+deploy\s/);
    expect(shown).toContain('permit-pty');
    expect(shown).not.toContain('permit-agent-forwarding');
    expect(shown).not.toContain('permit-port-forwarding');
    // ssh-keygen -L prints local time without a zone
    const [from, to] = /Valid: from (\S+) to (\S+)/.exec(shown).slice(1).map((t) => Date.parse(t));
    expect(to - Date.now()).toBeLessThanOrEqual(3_600_000 + 1000);
    expect(to - from).toBeLessThanOrEqual(3_600_000 + 61_000);
  });

  it('a missing CA key file is a named failure, not a crash', async () => {
    const d = scratch();
    keygen(join(d, 'user'));
    const report = await issue(configOf({ caKeyFile: join(d, 'absent'), principals: ['deploy'] }), grantOf(readFileSync(join(d, 'user.pub'), 'utf8').trim()));
    expect(report.ok).toBe(false);
    expect(report.result).toContain('AGENT_COMMAND_FAILED');
  });
});

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const sshTo = (port, d, cert) =>
  new Promise((resolve) => {
    const c = spawn('ssh', ['-p', String(port), '-i', join(d, 'user'), '-o', `CertificateFile=${cert}`, '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=5', `${userInfo().username}@127.0.0.1`, 'echo reached'], { cwd: d });
    let out = '';
    let err = '';
    c.stdout.on('data', (b) => (out += b));
    c.stderr.on('data', (b) => (err += b));
    c.on('close', (code) => resolve({ code, out, err }));
  });

describe('the machine accepts the certificate, then refuses it once it expires (BC-18)', () => {
  beforeAll(() => needs(haveSshd, `${SSHD}`));

  it('sshd admits the certified login while it is valid and refuses it after its end, and refuses another login', async () => {
    const d = scratch();
    keygen(join(d, 'ca'), 'ca');
    keygen(join(d, 'user'), 'person');
    keygen(join(d, 'host'), 'host');
    writeFileSync(join(d, 'principals'), 'deploy\n');
    const port = await freePort();
    writeFileSync(
      join(d, 'sshd_config'),
      [`Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${join(d, 'host')}`, `PidFile ${join(d, 'sshd.pid')}`, `TrustedUserCAKeys ${join(d, 'ca.pub')}`, `AuthorizedPrincipalsFile ${join(d, 'principals')}`, 'AuthorizedKeysFile none', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'UsePAM no', 'StrictModes no', 'LogLevel ERROR', ''].join('\n'),
    );
    const sshd = spawn(SSHD, ['-D', '-f', join(d, 'sshd_config')], { stdio: 'ignore', cwd: d });
    try {
      for (let i = 0; i < 50; i++) {
        const probe = await new Promise((r) => {
          const s = createServer();
          s.once('error', () => r(true));
          s.listen(port, '127.0.0.1', () => s.close(() => r(false)));
        });
        if (probe) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const pub = readFileSync(join(d, 'user.pub'), 'utf8').trim();
      const short = new Date(Date.now() + 4000).toISOString();
      const report = await issue(configOf({ caKeyFile: join(d, 'ca'), principals: ['deploy', 'other'] }), grantOf(pub, { expiresAt: short }));
      expect(report.ok, report.result).toBe(true);
      const cert = join(d, 'user-cert.pub');
      writeFileSync(cert, `${report.certificate}\n`);

      const during = await sshTo(port, d, cert);
      expect(during.out, during.err).toContain('reached');

      const otherReport = await issue(configOf({ caKeyFile: join(d, 'ca'), principals: ['deploy', 'other'] }), grantOf(pub, { id: '55555555-5555-4555-8555-555555555555', scope: { publicKey: pub, principal: 'other' }, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }));
      writeFileSync(join(d, 'other-cert.pub'), `${otherReport.certificate}\n`);
      const wrong = await sshTo(port, d, join(d, 'other-cert.pub'));
      expect(wrong.out).not.toContain('reached');
      expect(wrong.err).toMatch(/Permission denied/);

      await new Promise((r) => setTimeout(r, 5500));
      const after = await sshTo(port, d, cert);
      expect(after.out).not.toContain('reached');
      expect(after.err).toMatch(/Permission denied/);
    } finally {
      sshd.kill('SIGKILL');
    }
  }, 60_000);
});
