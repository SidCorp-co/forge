// A composition nobody waits on holds a bounded share of the query pool, so a request's read beside it is not queued behind it (ISS-2304 r14).
// @direct-test-of packages/core/src/db/pool-share.ts
// @direct-test-of packages/core/src/db/query-timing.ts

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { liftPoolShare, poolShare, withPoolShare } from '../../src/db/pool-share.js';

const SLEEPS = 24;
const SLEEP_S = 0.4;

async function readBeside(limit: number, liftAfterMs?: number) {
  const share = poolShare(limit);
  const started = performance.now();
  const behind = withPoolShare(share, () =>
    Promise.all(Array.from({ length: SLEEPS }, () => db.execute(sql`SELECT pg_sleep(${SLEEP_S})`))),
  );
  await new Promise((r) => setTimeout(r, 50));
  const asked = performance.now();
  await db.execute(sql`SELECT 1`);
  const read = performance.now() - asked;
  if (liftAfterMs !== undefined) {
    await new Promise((r) => setTimeout(r, liftAfterMs));
    liftPoolShare(share);
  }
  await behind;
  return { read, behind: performance.now() - started, inFlight: share.inFlight };
}

describe('a bounded pool share', () => {
  it('leaves a request read beside it unqueued, where an unbounded one queues it behind its statements', async () => {
    const unbounded = await readBeside(Number.POSITIVE_INFINITY);
    expect(unbounded.read).toBeGreaterThan(SLEEP_S * 1000 * 0.8);
    const bounded = await readBeside(2);
    expect(bounded.read).toBeLessThan(150);
    expect(bounded.inFlight).toBe(0);
  }, 60_000);

  it('sends every held statement at once when lifted, as a reader joining the work would', async () => {
    const lifted = await readBeside(1, 0);
    expect(lifted.behind).toBeLessThan(SLEEP_S * 1000 * 4);
  }, 60_000);
});
