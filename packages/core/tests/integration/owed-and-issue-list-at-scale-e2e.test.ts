// @direct-test-of packages/core/src/masters/owed-compose.ts
// @direct-test-of packages/core/src/masters/owed-read.ts
// @direct-test-of packages/core/src/pipeline/wedge-landed.ts
// @direct-test-of packages/core/src/pipeline/wedge-owed.ts
// @direct-test-of packages/core/src/release-batch/served-carriage.ts
// @direct-test-of packages/core/src/issues/search.ts
// @direct-test-of packages/core/src/issues/standing-read.ts
// @direct-test-of packages/core/src/requirements/owed-breakdowns.ts
// @direct-test-of packages/core/src/requirements/list-rows.ts
// @direct-test-of packages/core/src/release-batch/master-owed-acts.ts
// @direct-test-of packages/core/src/standing/read.ts
// @direct-test-of packages/core/src/standing/master-owed.ts
// @direct-test-of packages/core/src/devices/admissible.ts
// @direct-test-of packages/core/src/steward-notes/store.ts
// @direct-test-of packages/core/src/steward/asks.ts
// @direct-test-of packages/core/src/db/query-timing.ts

import { appendFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { currentQueryTiming } from '../../src/db/query-timing.js';
import { fingerprintOf, shapeTextOf } from '../../src/db/statement-shapes.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { bindTestRunner, createTestDevice, createTestUser } from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';
import { statementDepths } from '../helpers/statement-depth.js';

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
      timing,
      text,
      sent,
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

const OWED_STATEMENTS = 194;
const LIST_STATEMENTS = 54;
/**
 * How many statements deep the owed read and its standings part go (`helpers/statement-depth.ts`):
 * 24-25 and 9-10 while the standings read their notes and held items a kind a step and the
 * admissions waited on them, 19-20 and 6-7 since, a step of slack for a batch landing a step
 * later; lowered by a cut, never raised (ISS-2304).
 */
const OWED_STEPS = 21;
const OWED_STANDINGS_STEPS = 8;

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
    expect(
      m.most?.[1] ?? 0,
      `a shape sent ${m.most?.[1]} times: ${m.most?.[0]}`,
    ).toBeLessThanOrEqual(SHAPE_REPEATS_MAX);
    expect(m.statements).toBeLessThanOrEqual(OWED_STATEMENTS);
    const body = JSON.parse(m.text) as { work: Record<string, unknown> };
    expect(body.work).not.toHaveProperty('nudge');
    expect(body.work.owedLine).toEqual(expect.any(String));
  }, 600_000);

  it('builds the requirement standings once: the breakdowns part reads them from the standings part', async () => {
    const m = await measured(`/api/projects/${projectId}/masters/owed`);
    expect(m.status, m.text.slice(0, 600)).toBe(200);
    const sent = Number(/owed-breakdowns;dur=[\d.]+;desc="(\d+) quer/.exec(m.timing)?.[1] ?? NaN);
    expect(sent, m.timing).toBe(0);
  }, 600_000);

  it('reads what waits for a release once a read, not once for each part that asks', async () => {
    const m = await measured(`/api/projects/${projectId}/masters/owed`);
    expect(m.status, m.text.slice(0, 600)).toBe(200);
    // a statement weighing each issue's close: the waiting predicate. The release holds' reads join
    // only the few held issues and ask it of those alone
    const asked = m.sent.filter(
      (t) =>
        t.includes('machine_version') && t.includes('merged_at') && !t.includes('release_holds'),
    );
    expect(
      asked.map((t) => fingerprintOf(t)),
      'the waiting predicate was evaluated once for the roster, the notes owed, the landed rows and the carriers each',
    ).toHaveLength(1);
  }, 600_000);

  it('sends no further statement once its caller drops it, whichever part asks', async () => {
    const client = (db as unknown as { $client: { unsafe: Unsafe } }).$client;
    const unsafe = client.unsafe;
    const gone = new AbortController();
    let sent = 0;
    let refused = 0;
    client.unsafe = (...args: unknown[]) => {
      if (!currentQueryTiming()) return unsafe(...args);
      try {
        const q = unsafe(...args);
        sent += 1;
        if (sent === 20) gone.abort();
        return q;
      } catch (err) {
        refused += 1;
        throw err;
      }
    };
    try {
      const res = await app.request(`/api/projects/${projectId}/masters/owed`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: gone.signal,
      });
      expect(res.status).toBe(499);
      await new Promise((r) => setTimeout(r, 2_000));
    } finally {
      client.unsafe = unsafe;
    }
    expect(refused).toBeGreaterThan(0);
    expect(sent).toBeLessThan(60);
  }, 600_000);

  it('reads what a master owes in a bounded number of steps, the admissions beside the standings and no note in them', async () => {
    const path = `/api/projects/${projectId}/masters/owed`;
    await measured(path);
    const d = await statementDepths(async () => {
      const res = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
      expect(res.status).toBe(200);
      await res.text();
    });
    const standings = d.sent.get('owed-standings') ?? [];
    const said = `request ${d.request} steps, standings ${d.parts.get('owed-standings')}, admissible ${d.parts.get('owed-admissible')}`;
    if (process.env.OWED_SCALE_OUT) appendFileSync(process.env.OWED_SCALE_OUT, `## depth: ${said}\n`);
    expect(d.parts.get('owed-standings'), said).toBeLessThanOrEqual(OWED_STANDINGS_STEPS);
    expect(d.request, said).toBeLessThanOrEqual(OWED_STEPS);
    // the waits alone: a steward note says nothing a master's owed acts or holds read
    expect(standings.filter((s) => s.text.includes('steward_notes'))).toEqual([]);
    const admissions = (d.sent.get('owed-admissible') ?? []).find((s) =>
      /FROM runners r\s+JOIN projects p/.test(s.text),
    );
    expect(admissions?.step, said).toBeLessThan(Math.max(...standings.map((s) => s.step)));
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
