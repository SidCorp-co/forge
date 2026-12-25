// ISS-2304: the issue list with a status filter and a master's owed read, at forge-dev's size.
// On forge-dev (2026-12-25) the owed read sent 3,419 statements over 11.6 s for forge, and the board's
// issue list 52 statements with 1.6 to 5 s under the page's other reads. This seeds one project the
// shape of forge and holds each read to a ceiling of statements, so a read that asks once per row
// goes red here. Set OWED_SCALE_OUT to a file to keep each read's repeated statement shapes.
// @direct-test-of packages/core/src/masters/owed-compose.ts
// @direct-test-of packages/core/src/masters/owed-read.ts
// @direct-test-of packages/core/src/pipeline/wedge-landed.ts
// @direct-test-of packages/core/src/pipeline/wedge-owed.ts
// @direct-test-of packages/core/src/release-batch/served-carriage.ts
// @direct-test-of packages/core/src/issues/search.ts

import { appendFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { currentQueryTiming } from '../../src/db/query-timing.js';
import { fingerprintOf, shapeTextOf } from '../../src/db/statement-shapes.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { bindTestRunner, createTestDevice, createTestUser } from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';

let token: string;
let projectId: string;
let app: Awaited<typeof import('../../src/index.js')>['app'];

type Unsafe = (
  ...args: unknown[]
) => PromiseLike<unknown> & { handle: () => unknown; executed?: boolean };

async function measured(path: string) {
  const client = (db as unknown as { $client: { unsafe: Unsafe } }).$client;
  const sent: string[] = [];
  const unsafe = client.unsafe;
  client.unsafe = (...args: unknown[]) => {
    // a statement the request sends, as its Server-Timing counts it
    if (currentQueryTiming()) sent.push(String(args[0]));
    return unsafe(...args);
  };
  try {
    const started = performance.now();
    const res = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
    const text = await res.text();
    const timing = res.headers.get('Server-Timing') ?? '';
    const counted = Number(/desc="(\d+) quer/.exec(timing)?.[1] ?? sent.length);
    sent.splice(counted);
    const shapes = new Map<string, number>();
    const texts = new Map<string, string>();
    for (const t of sent) {
      shapes.set(fingerprintOf(t), (shapes.get(fingerprintOf(t)) ?? 0) + 1);
      texts.set(fingerprintOf(t), t);
    }
    const repeated = [...shapes].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
    if (process.env.OWED_SCALE_OUT)
      appendFileSync(
        process.env.OWED_SCALE_OUT,
        `${[
          `## ${path} -> ${res.status}: ${(performance.now() - started).toFixed(0)} ms, ${sent.length} statements | ${timing}`,
          ...repeated
            .slice(0, 40)
            .map(
              ([fp, n]) =>
                `  x${n} ${(texts.get(fp) ?? shapeTextOf(fp) ?? '').replace(/\s+/g, ' ').slice(0, 200)}`,
            ),
        ].join('\n')}\n`,
      );
    return {
      status: res.status,
      statements: sent.length,
      text,
      most: repeated[0] ?? null,
    };
  } finally {
    client.unsafe = unsafe;
  }
}

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  token = await signUserToken(ownerId);
  projectId = await seedAtScale(ownerId, {
    requirements: 88,
    criteriaPerRequirement: 8,
    issues: 1100,
    criteriaPerIssue: 5,
    verdictsPerCriterion: 2,
    releases: 200,
    feedback: 300,
    activityPerIssue: 8,
    open: 400,
    live: true,
    states: true,
  });
  const deviceId = await createTestDevice(ownerId);
  await bindTestRunner(projectId, deviceId);
  await db.execute(sql`ANALYZE`);
}, 900_000);

afterAll(closeWorld);

/** What the reads sent on this seed after ISS-2304, with a tenth's headroom. */
const OWED_STATEMENTS = 215;
const LIST_STATEMENTS = 54;

const LIST =
  'limit=25&offset=0&sort=standing&withAgentSessions=1&withFailureInfo=1&withPipelineHealth=1&withDependencies=1&withBuckets=1&status=needs_info&status=on_hold&status=awaiting_release';

/** The most times one statement shape may be sent in a read: a shape sent once per row goes over it. */
const SHAPE_REPEATS_MAX = 4;

describe('the board list and the owed read at forge-dev size', () => {
  it('reads what a master owes in a bounded number of statements, none sent once per row', async () => {
    const path = `/api/projects/${projectId}/masters/owed`;
    await measured(path);
    const m = await measured(path);
    expect(m.status, m.text.slice(0, 600)).toBe(200);
    // on 5be745edb this seed sent 315: a landed and a wedged check once per in_progress issue (x40
    // each), and a kept carriage once per verdict commit and release head (x42)
    expect(
      m.most?.[1] ?? 0,
      `a shape sent ${m.most?.[1]} times: ${m.most?.[0]}`,
    ).toBeLessThanOrEqual(SHAPE_REPEATS_MAX);
    expect(m.statements).toBeLessThanOrEqual(OWED_STATEMENTS);
    // the owed line once: the nudge repeats it whole and is not sent (ISS-2304)
    const body = JSON.parse(m.text) as { work: Record<string, unknown> };
    expect(body.work).not.toHaveProperty('nudge');
    expect(body.work.owedLine).toEqual(expect.any(String));
  }, 600_000);

  it('reads the board list sorted by standing under a status filter in a bounded number of statements', async () => {
    const path = `/api/projects/${projectId}/issues/search?${LIST}`;
    await measured(path);
    const m = await measured(path);
    expect(m.status, m.text.slice(0, 600)).toBe(200);
    expect(
      m.most?.[1] ?? 0,
      `a shape sent ${m.most?.[1]} times: ${m.most?.[0]}`,
    ).toBeLessThanOrEqual(SHAPE_REPEATS_MAX);
    expect(m.statements).toBeLessThanOrEqual(LIST_STATEMENTS);
  }, 600_000);
});
