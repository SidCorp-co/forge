// ISS-2304 r6: the standings and the owed read serve the deploy state and the probe as last observed,
// with when, refreshed in the background; no page request waits on an outbound call. Live on
// 5d240420d8 each waited 234-444 ms on Coolify and the probe. Here both answer after SLOW_MS: a request
// that waits on either sends an outbound call inside its own Server-Timing and takes longer than it.
// @direct-test-of packages/core/src/db/observed-reads.ts
// @direct-test-of packages/core/src/release-batch/serving-reading.ts
// @direct-test-of packages/core/src/standing/routes.ts
// @direct-test-of packages/core/src/masters/routes.ts

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { backgroundSettled } from '../../src/lib/background.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { bindTestRunner, createTestDevice, createTestUser } from '../helpers/factories.js';
import { seedProduction } from '../helpers/release-world.js';
import { seedAtScale } from '../helpers/scale-world.js';

const SLOW_MS = 2_500;
const COMMIT = 'c0ffee2'.padEnd(40, '0');
const PROBE_HOST = 'https://probe.slow.test';

let app: Awaited<typeof import('../../src/index.js')>['app'];
let token: string;
let projectId: string;
let server: Server;
let asked = 0;

type Observed = { what: string; observedAt: string | null };

/** One GET: its status, body, outbound calls by its own Server-Timing, and wall time. */
async function read(path: string) {
  const started = performance.now();
  const res = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
  const body = (await res.json()) as Record<string, unknown>;
  const timing = res.headers.get('Server-Timing') ?? '';
  const calls = Number(/(?:^|, )http;dur=[\d.]+;desc="(\d+) call/.exec(timing)?.[1] ?? NaN);
  return { status: res.status, body, calls, ms: performance.now() - started, timing };
}

beforeAll(async () => {
  testEnv();
  server = createServer((req, res) => {
    asked += 1;
    const path = String(req.url).split('?')[0] ?? '';
    const deployment = {
      deployment_uuid: 'd-slow',
      status: 'finished',
      created_at: '2026-12-26T08:00:00.000Z',
      commit: COMMIT,
    };
    const body = path.startsWith('/commit/')
      ? { commit: COMMIT }
      : { count: 1, deployments: [deployment] };
    res.setHeader('content-type', 'application/json');
    setTimeout(() => res.end(JSON.stringify(body)), SLOW_MS);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const passThrough = globalThis.fetch;
  vi.stubGlobal('fetch', (input: URL | string | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(PROBE_HOST)
      ? passThrough(`${base}${url.slice(PROBE_HOST.length)}`, init)
      : passThrough(input, init);
  });
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  token = await signUserToken(ownerId);
  projectId = await seedAtScale(ownerId, {
    requirements: 4,
    criteriaPerRequirement: 2,
    issues: 30,
    criteriaPerIssue: 2,
    verdictsPerCriterion: 2,
    releases: 6,
    feedback: 4,
    activityPerIssue: 2,
    open: 12,
    live: true,
    states: true,
  });
  await seedProduction({
    projectId,
    ownerId,
    config: { baseUrl: base, targets: [{ id: 't-live', label: 'live', resourceUuid: 'app-slow' }] },
    probes: 'source',
    probeUrl: `${PROBE_HOST}/commit/${projectId}`,
    probePath: 'commit',
  });
  await bindTestRunner(projectId, await createTestDevice(ownerId));
  await db.execute(sql`ANALYZE`);
}, 300_000);

afterAll(async () => {
  await backgroundSettled();
  vi.unstubAllGlobals();
  await new Promise<void>((done) => server.close(() => done()));
  await closeWorld();
});

const ROUTES = () => [
  `/api/projects/${projectId}/standings`,
  `/api/projects/${projectId}/masters/owed`,
];

describe('a page read waits on no platform', () => {
  it('answers before the platform does, sending no outbound call, and says nothing was observed yet', async () => {
    for (const path of ROUTES()) {
      const r = await read(path);
      expect(r.status, JSON.stringify(r.body).slice(0, 400)).toBe(200);
      expect(r.calls, `${path} waited on an outbound call: ${r.timing}`).toBe(0);
      expect(r.ms, path).toBeLessThan(SLOW_MS);
      const shown = r.body.observed as Observed[];
      expect(shown.map((o) => o.what)).toContain('live: deploy state and probe');
      expect(shown.filter((o) => o.observedAt !== null), path).toEqual([]);
    }
  }, 60_000);

  it('serves the reading the background observed, with when, and still asks no platform', async () => {
    await backgroundSettled();
    expect(asked).toBeGreaterThan(0);
    for (const path of ROUTES()) {
      const r = await read(path);
      expect(r.calls, `${path} waited on an outbound call: ${r.timing}`).toBe(0);
      expect(r.ms, path).toBeLessThan(SLOW_MS);
      const shown = r.body.observed as Observed[];
      expect(shown.map((o) => o.what)).toContain('live: deploy state and probe');
      for (const o of shown) expect(Date.parse(o.observedAt ?? ''), o.what).toBeLessThan(Date.now());
    }
  }, 60_000);
});
