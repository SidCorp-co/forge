// ISS-2304: an id list bound a parameter an id: 10,762 and 7,954 over this seed, 3,515 and 2,907 as arrays.
// @direct-test-of packages/core/src/db/raw-sql.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { currentQueryTiming } from '../../src/db/query-timing.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestUser, seedOrg } from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';

let app: Awaited<typeof import('../../src/index.js')>['app'];
let token: string;

async function sentBy(path: string): Promise<string[]> {
  const client = (db as unknown as { $client: { unsafe: (...a: unknown[]) => unknown } }).$client;
  const unsafe = client.unsafe;
  const sent: string[] = [];
  client.unsafe = (...args: unknown[]) => {
    if (currentQueryTiming()) sent.push(String(args[0]));
    return unsafe(...args);
  };
  try {
    const res = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status, await res.clone().text()).toBe(200);
    await res.text();
  } finally {
    client.unsafe = unsafe;
  }
  return sent;
}

const bound = (statements: readonly string[]) =>
  statements.reduce((n, t) => n + (t.match(/\$\d+/g)?.length ?? 0), 0);

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  token = await signUserToken(ownerId);
  const orgId = await seedOrg(ownerId);
  for (let n = 0; n < 2; n++)
    await seedAtScale(
      ownerId,
      {
        requirements: 30,
        criteriaPerRequirement: 4,
        issues: 500,
        criteriaPerIssue: 5,
        verdictsPerCriterion: 2,
        releases: 40,
        feedback: 150,
        activityPerIssue: 2,
        open: 300,
        live: true,
        states: true,
      },
      { orgId },
    );
  await db.execute(sql`ANALYZE`);
}, 900_000);

afterAll(closeWorld);

describe("the parameters a person's read binds", () => {
  it.each([
    ['/api/me/attention', 5_000],
    ['/api/me/home', 4_000],
  ])('%s sends its id lists as arrays, not one parameter an id', async (path, most) => {
    await sentBy(path);
    const sent = await sentBy(path);
    expect(bound(sent), `${sent.length} statements`).toBeLessThan(most);
  });
});
