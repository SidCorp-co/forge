// @direct-test-of ops/security-checks/security-checks.cjs
// Red-first: each planted case names the rule it breaks. Same finding twice alerts once, a new one
// alerts, an empty observation on empty state is quiet.
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { test } from 'vitest';

const c = createRequire(import.meta.url)('./security-checks.cjs');

const alertsOf = (check, found, state, opts) => {
  const d = c.freshAgainst(found, state, opts);
  return { alerts: c.alertLines(check, d.fresh, found.length).filter((l) => l.startsWith('::forge alert')), next: d.next };
};

test('empty observation on empty state is quiet', () => {
  for (const [check, obs, p] of [
    ['dependency-audit', { audits: [] }, {}],
    ['secret-scan', { report: '[]' }, {}],
    ['host-diff', { host: 'h', users: '', authkeys: '', cron: '', units: '', ports: '', containers: '', logins: '' }, {}],
    ['edge-log', { lines: [], iocs: [{ kind: 'net', value: '45.8.68.0/24' }] }, {}],
    ['db-drift', { catalog: '' }, { expected: ['fn|x'] }],
  ]) {
    assert.deepStrictEqual(alertsOf(check, c.evaluate(check, obs, p), {}).alerts, [], check);
  }
});

const NPM = JSON.stringify({ vulnerabilities: { lodash: { name: 'lodash', severity: 'high', via: [{ source: 1106913, name: 'lodash', title: 'Prototype Pollution', url: 'https://github.com/advisories/GHSA-x', severity: 'high' }] }, a: { name: 'a', severity: 'low', via: ['lodash'] } } });

test('dependency-audit: a vulnerable lockfile alerts once, the same finding twice alerts once, a new advisory alerts', () => {
  const obs = { audits: [{ kind: 'npm', dir: '.', output: NPM }] };
  const f = c.evaluate('dependency-audit', obs, {});
  assert.strictEqual(f.length, 1);
  const first = alertsOf('dependency-audit', f, {});
  assert.strictEqual(first.alerts.length, 1);
  assert.strictEqual(alertsOf('dependency-audit', f, first.next).alerts.length, 0);
  const more = JSON.parse(NPM);
  more.vulnerabilities.minimist = { name: 'minimist', severity: 'critical', via: [{ source: 5, name: 'minimist', title: 'PP', url: 'u', severity: 'critical' }] };
  const f2 = c.evaluate('dependency-audit', { audits: [{ kind: 'npm', dir: '.', output: JSON.stringify(more) }] }, {});
  assert.strictEqual(alertsOf('dependency-audit', f2, first.next).alerts.length, 1);
});

test('dependency-audit: govulncheck reports only called symbols; cargo audit reads its list; unreadable output throws', () => {
  const go = '{"osv":{"id":"GO-1","summary":"bad"}}\n{"finding":{"osv":"GO-1","fixed_version":"v1.2.3","trace":[{"module":"m","version":"v1.0.0","package":"p","function":"F"}]}}\n{"finding":{"osv":"GO-2","trace":[{"module":"m","version":"v1.0.0"}]}}';
  assert.strictEqual(c.evaluate('dependency-audit', { audits: [{ kind: 'govulncheck', dir: 'g', output: go }] }, {}).length, 1);
  const cargo = JSON.stringify({ vulnerabilities: { list: [{ advisory: { id: 'RUSTSEC-1', title: 't' }, package: { name: 'x', version: '1' } }] } });
  assert.strictEqual(c.evaluate('dependency-audit', { audits: [{ kind: 'cargo', dir: 'r', output: cargo }] }, {}).length, 1);
  assert.throws(() => c.evaluate('dependency-audit', { audits: [{ kind: 'npm', dir: '.', output: 'not json' }] }, {}), /not JSON/);
});

test('secret-scan: a leak alerts once and the summary carries no secret; range is only the new commits', () => {
  const rep = JSON.stringify([{ RuleID: 'aws-key', File: 'a.env', Commit: 'abcdef1234', StartLine: 3, Description: 'AWS key', Secret: 'REDACTED', Match: 'AKIA-should-never-appear', Email: 'x@y' }]);
  const f = c.evaluate('secret-scan', { report: rep }, {});
  assert.ok(!JSON.stringify(f).includes('AKIA'));
  const a = alertsOf('secret-scan', f, {});
  assert.strictEqual(a.alerts.length, 1);
  assert.strictEqual(alertsOf('secret-scan', f, a.next).alerts.length, 0);
  assert.strictEqual(c.scanRange('aaa', 'bbb', {}), 'aaa..bbb');
  assert.strictEqual(c.scanRange('bbb', 'bbb', {}), null);
  assert.strictEqual(c.scanRange(null, 'bbb', { initial: 7 }), '-n 7 bbb');
  assert.strictEqual(c.scanRange('aaa', 'bbb', { lastIsAncestor: false }), '-n 50 bbb');
});

const HOST = { host: 'epod', users: 'root:x:0:0:r:/root:/bin/bash\ndaemon:x:1:1::/:/usr/sbin/nologin', authkeys: 'root 256 SHA256:AAA owner@mac (ED25519)', cron: '', units: '', ports: 'tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))\ntcp LISTEN 0 4096 127.0.0.1:5432 0.0.0.0:*', containers: 'web ghcr.io/x/web:1.2', logins: 'Accepted publickey for root from 10.1.2.3 port 5 ssh2: ED25519 SHA256:AAA' };
const ALLOW = { allow: { users: ['root'], keys: ['SHA256:AAA'], ports: [22], images: ['ghcr.io/x/'], loginNets: ['10.0.0.0/8'] } };

test('host-diff: baseline is quiet; a new authorized key alerts once', () => {
  assert.deepStrictEqual(c.evaluate('host-diff', HOST, ALLOW), []);
  const planted = { ...HOST, authkeys: `${HOST.authkeys}\nroot 256 SHA256:EVIL attacker (ED25519)` };
  const f = c.evaluate('host-diff', planted, ALLOW);
  assert.strictEqual(f.length, 1);
  const a = alertsOf('host-diff', f, {});
  assert.strictEqual(a.alerts.length, 1);
  assert.strictEqual(alertsOf('host-diff', f, a.next).alerts.length, 0);
});

test('host-diff: user, cron, unit, port, container and unknown-ip login each alert; loopback ports and tag bumps do not', () => {
  const p = { ...HOST, users: `${HOST.users}\nbob:x:1001:1001::/home/bob:/bin/bash`, cron: '/etc/cron.d/x|* * * * * root /tmp/a', units: 'evil.service enabled', ports: `${HOST.ports}\nudp UNCONN 0 0 0.0.0.0:4444 0.0.0.0:*`, containers: `${HOST.containers}\nweb ghcr.io/x/web:2.0\nminer docker.io/evil/miner:1`, logins: `${HOST.logins}\nAccepted publickey for root from 2.59.152.9 port 9 ssh2` };
  const kinds = c.evaluate('host-diff', p, { allow: { ...ALLOW.allow, ioc: ['2.59.152.0/24'] } }).map((f) => f.fingerprint.split(':')[2]).sort();
  assert.deepStrictEqual(kinds, ['container', 'cron', 'login', 'port', 'unit', 'user']);
});

test('edge-log: a line from a listed network alerts once; a handful of catalogue GETs does not; an empty list throws', () => {
  const iocs = [{ kind: 'net', value: '45.8.68.0/24' }, { kind: 'net', value: '2a03:1b20::/32' }, { kind: 'user_agent', value: 'curl/7.88.1' }];
  const clf = '45.8.68.7 - - [24/Dec/2026:10:00:00 +0000] "POST /wp-login.php HTTP/1.1" 404 10 "-" "Mozilla"';
  const f = c.evaluate('edge-log', { lines: [clf, clf, '9.9.9.9 - - [x] "GET / HTTP/1.1" 200 1 "-" "Mozilla"'], iocs }, {});
  assert.strictEqual(f.length, 1);
  const a = alertsOf('edge-log', f, {});
  assert.strictEqual(a.alerts.length, 1);
  assert.strictEqual(alertsOf('edge-log', f, a.next).alerts.length, 0);
  const shop = '45.8.68.7 - - [x] "GET /products/a HTTP/1.1" 200 1 "-" "Mozilla"';
  assert.deepStrictEqual(c.evaluate('edge-log', { lines: [shop, shop], iocs }, {}), []);
  const json = JSON.stringify({ ClientHost: '2a03:1b20:1::5', RequestMethod: 'GET', RequestPath: '/.env', 'request_User-Agent': 'x' });
  assert.strictEqual(c.evaluate('edge-log', { lines: [json], iocs }, {}).length, 1);
  const ua = '8.8.8.8 - - [x] "GET /a HTTP/1.1" 200 1 "-" "curl/7.88.1"';
  assert.strictEqual(c.evaluate('edge-log', { lines: [ua], iocs }, {}).length, 1);
  assert.throws(() => c.evaluate('edge-log', { lines: [clf], iocs: [] }, {}), /IOC list is empty/);
});

test('db-drift: expected set replays CREATE and DROP; a hand-made function alerts once; a migration-made one does not', () => {
  const exp = c.expectedFromMigrations([
    { name: '0002.sql', sql: 'DROP TRIGGER IF EXISTS t_old ON "jobs";\n-- CREATE FUNCTION commented()\nCREATE TRIGGER t_new BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION f_b();' },
    { name: '0001.sql', sql: 'CREATE OR REPLACE FUNCTION "f_a"() RETURNS trigger AS $$ x $$;\nCREATE FUNCTION f_b() RETURNS trigger AS $$ x $$;\nCREATE TRIGGER t_old AFTER UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION f_a();' },
    { name: '0003.sql', sql: 'DROP FUNCTION f_a();' },
  ]);
  assert.deepStrictEqual(exp, ['fn|f_b', 'trigger|jobs.t_new']);
  const catalog = 'fn|f_b\ntrigger|jobs.t_new\nfn|ir_20261223_backdoor';
  const f = c.evaluate('db-drift', { catalog }, { expected: exp });
  assert.deepStrictEqual(f.map((x) => x.fingerprint), ['drift:fn:ir_20261223_backdoor']);
  const a = alertsOf('db-drift', f, {});
  assert.strictEqual(a.alerts.length, 1);
  assert.strictEqual(alertsOf('db-drift', f, a.next).alerts.length, 0);
  assert.throws(() => c.evaluate('db-drift', { catalog }, { expected: [] }), /expected is empty/);
  assert.throws(() => c.evaluate('db-drift', { catalog: 'junk' }, { expected: exp }), /catalog line/);
});

test('state: a finding that went away and came back alerts again; learn records the baseline silently', () => {
  const f = [{ fingerprint: 'a', summary: 's' }];
  const s1 = c.freshAgainst(f, {}, {}).next;
  const gone = c.freshAgainst([], s1, {}).next;
  assert.strictEqual(c.freshAgainst(f, gone, {}).fresh.length, 1);
  assert.strictEqual(c.freshAgainst(f, {}, { learn: true }).fresh.length, 0);
  assert.strictEqual(c.freshAgainst(f, c.freshAgainst(f, {}, { learn: true }).next, { learn: true }).fresh.length, 0);
  assert.strictEqual(c.freshAgainst([{ fingerprint: 'b', summary: 's' }], c.freshAgainst(f, {}, {}).next, { learn: true }).fresh.length, 1);
});

test('addresses: v4 and v6 nets match, a bad CIDR is refused', () => {
  assert.ok(c.inNet(c.ipBig('45.8.68.200'), c.parseNet('45.8.68.0/24')));
  assert.ok(!c.inNet(c.ipBig('45.8.69.1'), c.parseNet('45.8.68.0/24')));
  assert.ok(c.inNet(c.ipBig('2a0c:5700:ffff::1'), c.parseNet('2a0c:5700::/29')));
  assert.ok(!c.inNet(c.ipBig('1.2.3.4'), c.parseNet('2a0c:5700::/29')));
  assert.strictEqual(c.parseNet('1.2.3.4/33'), null);
});
