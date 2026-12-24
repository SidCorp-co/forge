// ISS-2145 / REQ-147 BC-1: the Waiting on and Needs attention filters and the `standing` order are
// read from the one standing read BEFORE the page and the counts, so a count is the rows of its filter.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, type Doc, ok, requester, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

let say: ReturnType<typeof requester>;
let projectId = '';
const ids: Record<number, string> = {};
const AT = new Date(Date.UTC(2026, 11, 1, 10, 0, 0));
// seq, status, priority, hours since the last write
const SEED: [number, string, string, number][] = [
  [1, 'open', 'low', 100], // the blocker: nothing holds it, quiet
  [2, 'open', 'critical', 1], // blocked by 1
  [3, 'open', 'high', 2],
  [4, 'open', 'high', 50], // same priority as 3, older write: first
  [5, 'closed', 'high', 500], // finished: never quiet, blocked or waiting
];

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const owner = (await createTestUser({ verified: true })).id;
  say = requester(app, { owner: await signUserToken(owner) });
  projectId = (await createTestProject(owner)).id;
  for (const [seq, status, priority, hours] of SEED) {
    const { id } = await createTestIssue(projectId, owner, seq, {
      status,
      priority,
      createdAt: AT,
    });
    ids[seq] = id;
    await db.execute(
      sql`UPDATE issues SET updated_at = ${new Date(Date.now() - hours * 3_600_000).toISOString()} WHERE id = ${id}`,
    );
  }
  ok(
    await say('owner', 'POST', `/api/issues/${ids[2]}/dependencies`, {
      dependsOnId: ids[1],
      kind: 'blocks',
    }),
  );
  // the edge write touches both rows; put the writes back
  for (const [seq, , , hours] of SEED)
    await db.execute(
      sql`UPDATE issues SET updated_at = ${new Date(Date.now() - hours * 3_600_000).toISOString()} WHERE id = ${ids[seq]}`,
    );
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const search = async (qs: string) =>
  ok(
    await say(
      'owner',
      'GET',
      `/api/projects/${projectId}/issues/search?withBuckets=1${/(^|&)limit=/.test(qs) ? '' : '&limit=200'}&${qs}`,
    ),
  );
const keysOf = (body: Doc) => (body.items as Doc[]).map((r) => r.displayId as string);
const total = (body: Doc) =>
  Object.values((body.buckets as { byStatus: Record<string, number> }).byStatus).reduce(
    (a, b) => a + b,
    0,
  );

describe('Needs attention', () => {
  it.each([
    ['blocked', ['ISS-2']],
    ['blocking', ['ISS-1']],
    ['quiet', ['ISS-1', 'ISS-4']],
  ])('%s lists its issues, and its bucket total is those rows', async (flag, keys) => {
    const body = await search(`attention=${flag}`);
    expect(keysOf(body).sort()).toEqual(keys);
    expect(total(body)).toBe(keys.length);
  });

  it('a finished issue is never quiet, blocked or blocking', async () => {
    for (const flag of ['blocked', 'blocking', 'quiet'])
      expect(keysOf(await search(`attention=${flag}`))).not.toContain('ISS-5');
  });

  it('two flags are a union', async () => {
    expect(keysOf(await search('attention=blocked&attention=quiet')).sort()).toEqual([
      'ISS-1',
      'ISS-2',
      'ISS-4',
    ]);
  });

  it('an unknown flag is refused by name', async () => {
    const res = await say(
      'owner',
      'GET',
      `/api/projects/${projectId}/issues/search?attention=late`,
    );
    expect(res.status).toBe(400);
  });
});

describe('Waiting on', () => {
  it('an issue held back by another waits on that issue, and the count is the rows', async () => {
    const body = await search('waitingOn=issue');
    expect(keysOf(body)).toEqual(['ISS-2']);
    expect(total(body)).toBe(1);
  });

  it('Waiting on me lists nothing while no question is asked of the viewer by name', async () => {
    const body = await search('waitingOn=me');
    expect(keysOf(body)).toEqual([]);
    expect(total(body)).toBe(0);
  });
});

describe('the standing order', () => {
  it('reads blocked first, then the rest by priority, then the oldest write', async () => {
    const body = await search('sort=standing&status=open');
    // 2 is blocked (tier 1) though critical-priority sorts it first anyway; 4 beats 3 on the older write
    expect(keysOf(body)).toEqual(['ISS-2', 'ISS-4', 'ISS-3', 'ISS-1']);
  });

  it('a blocked low-priority issue still precedes unblocked high-priority ones', async () => {
    await db.execute(sql`UPDATE issues SET priority = 'low' WHERE id = ${ids[2]}`);
    const body = await search('sort=standing&status=open');
    expect(keysOf(body)[0]).toBe('ISS-2');
    await db.execute(sql`UPDATE issues SET priority = 'critical' WHERE id = ${ids[2]}`);
  });

  it('pages in that order without skipping or repeating', async () => {
    const one = await search('sort=standing&status=open&limit=2&offset=0');
    const two = await search('sort=standing&status=open&limit=2&offset=2');
    expect([...keysOf(one), ...keysOf(two)]).toEqual(
      keysOf(await search('sort=standing&status=open')),
    );
  });
});
