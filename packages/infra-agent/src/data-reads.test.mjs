// @direct-test-of packages/infra-agent/src/data-reads.mjs
// @direct-test-of packages/infra-agent/src/k8s.mjs
// @direct-test-of packages/infra-agent/src/config.mjs
// @direct-test-of packages/infra-agent/src/params.mjs
// ISS-1847 c10: the typed reads that stand where a shell on the hub stood. What must never happen: SQL
// from an order, a write, another service's database, a secret or a customer in a row, or a failure
// that prints the app's connection.

import { SERVER_DATA_READ_LIMITS, SERVER_DATA_READS } from '@forge/contracts/server-data-reads';
import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.mjs';
import { assertReadOnly, DATA_READS } from './data-reads.mjs';
import { k8sActions } from './k8s.mjs';
import { scopeToService } from './params.mjs';

const APP = { target: 'deployment/hub-cnw-api', container: 'hub-cnw-api' };
const machine = (over = {}) => ({
  kind: 'k8s',
  environment: 'prod',
  namespace: 'hub',
  kubeconfig: '/etc/forge-infra/hub.kubeconfig',
  targets: ['deployment/hub-cnw-api', 'deployment/hub-lsm-api'],
  services: { 'hub-cnw': { targets: ['deployment/hub-cnw-api'], dataReads: APP }, 'hub-lsm': { targets: ['deployment/hub-lsm-api'] } },
  ...over,
});
const configOf = (s) => parseConfig({ coreUrl: 'https://core.test', projects: [{ id: '11111111-1111-4111-8111-111111111111', tokenEnv: 'T', servers: { rke2: s } }] }).projects[0].servers.rke2;

const POD = 'hub-cnw-api-5d9f7c6b8-abcde';
/** A cluster whose one pod answers `stdout` to the program; keeps every argv. */
function cluster(stdout, code = 0) {
  const calls = [];
  const run = async (_file, args) => {
    calls.push(args);
    const at = args.indexOf('exec');
    if (at >= 0) return { code, stdout, stderr: '', timedOut: false };
    const body = args.includes('pods')
      ? { items: [{ metadata: { name: POD, ownerReferences: [{ kind: 'ReplicaSet', name: 'hub-cnw-api-5d9f7c6b8' }] } }] }
      : { spec: { selector: { matchLabels: { app: 'hub' } } } };
    return { code: 0, stdout: JSON.stringify(body), stderr: '', timedOut: false };
  };
  return { calls, run, execs: () => calls.filter((a) => a.includes('exec')) };
}
const read = (c, params, service = 'hub-cnw', s = machine()) =>
  k8sActions.data_read({ server: scopeToService(configOf(s), service), params, env: {}, run: c.run, mode: 'immediate' });
const refusal = async (p) => (await Promise.resolve().then(p).catch((e) => e)).code;
const ordered = (c) => JSON.parse(c.execs()[0].at(-1));
const rows = (...list) => `a boot notice\nFORGE_ROWS ${JSON.stringify(list)}\n`;

describe('a typed data read runs the one SELECT its name stands for', () => {
  it('holds the reads and limits core offers, each one plain SELECT naming no secret, customer or amount', () => {
    expect(Object.keys(DATA_READS)).toEqual([...SERVER_DATA_READS]);
    expect(SERVER_DATA_READ_LIMITS).toMatchObject({ rows: 20, defaultRows: 10 });
    for (const [name, r] of Object.entries(DATA_READS)) {
      expect(assertReadOnly(name, r.sql)).toBe(r.sql);
      expect(r.sql, name).not.toMatch(/auth_token|client_id|store_hash|customer|total|email|phone|context|\*/i);
    }
  });

  it('runs in a pod the declared workload owns, in the named container, the site bound and never in the SQL', async () => {
    const c = cluster(rows({ id: 20436, site: 'MefYu', status: 'Suspended', platform: null }));
    const out = await read(c, { read: 'site_status', site: "Mef_Yu's" });
    expect(out).toEqual({ ok: true, result: 'site_status: 1 row(s)\nid: 20436; site: MefYu; status: Suspended; platform: none' });
    const argv = c.execs()[0];
    expect(argv.slice(argv.indexOf('exec'), argv.indexOf('exec') + 6)).toEqual(['exec', POD, '-c', 'hub-cnw-api', '--', 'php']);
    expect(ordered(c).values).toEqual(['0', "%Mef\\_Yu's%", '0']);
    expect(ordered(c).sql).not.toContain('Mef');
    expect(ordered(c).sql).toMatch(/LIMIT 11$/);
    expect(argv.join(' ')).toContain('START TRANSACTION READ ONLY');
  });

  it('says when more rows exist, and cuts at a whole row', async () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ id: i, title: 'x'.repeat(250) }));
    const out = await read(cluster(rows(...many)), { read: 'system_alerts', limit: 20 });
    expect(out.result.length).toBeLessThanOrEqual(3800);
    expect(out.result).toMatch(/^system_alerts: 1\d row\(s\), more were left out/);
    expect(out.result.split('\n').slice(1).every((l) => l.endsWith('x'.repeat(250)))).toBe(true);
  });
});

describe('what is not one of the reads never reaches the cluster', () => {
  it.each([
    ['free SQL as the name', { read: 'SELECT auth_token FROM sites' }, 'AGENT_DATA_READ_UNLISTED'],
    ['a write as the name', { read: 'suspend_site', site: '20436' }, 'AGENT_DATA_READ_UNLISTED'],
    ['an inherited name', { read: 'constructor' }, 'AGENT_DATA_READ_UNLISTED'],
    ['no name', { site: '20436' }, 'AGENT_DATA_READ_UNLISTED'],
    ['SQL in a field of its own', { read: 'site_status', site: '1', sql: 'DELETE FROM sites' }, 'AGENT_PARAM_UNKNOWN'],
    ['SQL in the site', { read: 'site_status', site: "x'; DELETE FROM sites; --" }, 'AGENT_PARAM_INVALID'],
    ['orders of a named site', { read: 'site_orders', site: 'MefYu' }, 'AGENT_PARAM_INVALID'],
    ['orders of every site', { read: 'site_orders' }, 'AGENT_PARAM_INVALID'],
    ['a dump by limit', { read: 'system_alerts', limit: 100000 }, 'AGENT_PARAM_INVALID'],
  ])('%s', async (_what, params, code) => {
    const c = cluster(rows());
    expect(await refusal(() => read(c, params))).toBe(code);
    expect(c.calls).toEqual([]);
  });

  it.each([
    "UPDATE sites SET status = 1",
    "SELECT 1; DROP TABLE sites",
    "SELECT * FROM sites INTO OUTFILE '/tmp/x'",
    "SELECT id FROM sites FOR UPDATE",
    "WITH x AS (SELECT 1) DELETE FROM sites",
    "SELECT 1 /* */ FROM sites",
  ])('a statement planted in the table is not run: %s', (sql) => {
    expect(() => assertReadOnly('planted', sql)).toThrow(/^AGENT_DATA_READ_NOT_READ_ONLY/);
  });
});

describe('each service reads its own app or none', () => {
  it('a service that declares no app is refused, never handed its neighbour’s', async () => {
    const c = cluster(rows());
    expect(await refusal(() => read(c, { read: 'system_alerts' }, 'hub-lsm'))).toBe('AGENT_DATA_READS_UNDECLARED');
    expect(c.calls).toEqual([]);
  });

  it.each([
    ['on a machine shared by services', { dataReads: APP }, /declares it on each service/],
    ['on another kind', { kind: 'docker', services: undefined, dataReads: APP }, /only a k8s machine/],
    ['naming a workload of another service', { services: { 'hub-lsm': { targets: ['deployment/hub-lsm-api'], dataReads: APP } } }, /not one of its targets/],
    ['with a credential beside it', { services: { 'hub-cnw': { targets: [APP.target], dataReads: { ...APP, password: 'x' } } } }, /is \{ "target"/],
  ])('the config is refused %s', (_what, over, why) => {
    expect(() => configOf(machine(over))).toThrow(why);
  });
});

it('a failure says its class and code and prints nothing of the connection', async () => {
  const leak = "SQLSTATE[HY000] Access denied for user 'hub'@'10.0.0.4' (using password: hunter22x)";
  const failed = await read(cluster(`${leak}\nFORGE_FAILED PDOException 1045\n`, 3), { read: 'system_alerts' });
  expect(failed).toEqual({ ok: false, result: 'AGENT_DATA_READ_FAILED: system_alerts did not answer: the app raised PDOException 1045' });
  const silent = await read(cluster(leak, 255), { read: 'system_alerts' });
  expect(silent.result).toBe("AGENT_DATA_READ_FAILED: system_alerts did not answer: the app's container exited 255");
});
