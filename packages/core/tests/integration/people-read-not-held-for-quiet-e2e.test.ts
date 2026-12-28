// ISS-2304 round 10: on forge-dev the owed read's parts all ended near 3.7 s, a part of 3 statements
// among them. A read of one project gathered its people reads for the request's next quiet point, so
// the requirement standings, and every part reading them, waited until no statement of the ~50
// parts beside them was outstanding. A read of one project now sends its people read as asked.
// @direct-test-of packages/core/src/lib/people.ts
// @direct-test-of packages/core/src/db/read-memo.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { newQueryTiming, withQueryTiming } from '../../src/db/query-timing.js';
import { readAcross, withReadMemo } from '../../src/db/read-memo.js';
import { peopleOf } from '../../src/lib/people.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestUser } from '../helpers/factories.js';

const SLOW_MS = 1_500;

let userId: string;

beforeAll(async () => {
  testEnv();
  userId = (await createTestUser({ verified: true })).id;
});

afterAll(closeWorld);

/** How long `peopleOf` takes beside one slow statement of the same read, inside `wrap`. */
async function beside(wrap: (fn: () => Promise<number>) => Promise<number>): Promise<number> {
  return withQueryTiming(newQueryTiming(), () =>
    withReadMemo(() =>
      wrap(async () => {
        // a query builder sends nothing until it is awaited: send it now
        const slow = Promise.resolve(db.execute(sql`SELECT pg_sleep(${SLOW_MS / 1000})`));
        await new Promise((r) => setTimeout(r, 50));
        const at = performance.now();
        const named = await peopleOf([userId]);
        const took = performance.now() - at;
        await slow;
        expect(named.get(userId)?.name).toEqual(expect.any(String));
        return took;
      }),
    ),
  );
}

describe('a people read inside a read of one project', () => {
  it('is sent as asked, never held until an unrelated slow statement of the same read answers', async () => {
    const took = await beside((fn) => fn());
    expect(
      took,
      `peopleOf took ${took.toFixed(0)} ms beside a ${SLOW_MS} ms statement`,
    ).toBeLessThan(SLOW_MS / 2);
  });

  it('is still gathered for the quiet point in a read across projects', async () => {
    const took = await beside(async (fn) => {
      const [first] = await readAcross(
        ['a', 'b'],
        (p) => p,
        async (p) => (p === 'a' ? fn() : 0),
      );
      return first ?? 0;
    });
    expect(took).toBeGreaterThanOrEqual(SLOW_MS * 0.9);
  });
});
