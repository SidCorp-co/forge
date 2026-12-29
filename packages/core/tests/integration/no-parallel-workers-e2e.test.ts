// @direct-test-of packages/core/src/db/client.ts
// @direct-test-of packages/core/src/queue/boss.ts
// @direct-test-of packages/core/src/middleware/rate-limit.ts
// @direct-test-of packages/core/src/integrations/rocketchat/connection-manager.ts
// ISS-2344: parallel workers' shared memory is what a container's small /dev/shm refuses.
import { sql } from 'drizzle-orm';
import pg from 'pg';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { sessionClientOptions } from '../../src/integrations/rocketchat/connection-manager.js';
import { storePoolOptions } from '../../src/middleware/rate-limit.js';
import { boss, startBoss, stopBoss } from '../../src/queue/boss.js';

const SETTING = "SELECT current_setting('max_parallel_workers_per_gather') AS v";

afterAll(async () => {
  await stopBoss();
});

describe('every connection core opens', () => {
  it('a plain connection keeps the server default, so the reads below can tell', async () => {
    const plain = postgres(process.env.DATABASE_URL as string, { max: 1, onnotice: () => {} });
    try {
      const [row] = await plain.unsafe<{ v: string }[]>(SETTING);
      expect(row?.v).not.toBe('0');
    } finally {
      await plain.end({ timeout: 5 });
    }
  });

  it('the query pool asks for no parallel workers, on every connection it holds', async () => {
    const reads = await Promise.all(
      Array.from({ length: 4 }, () =>
        db.transaction(async (tx) => (await tx.execute<{ v: string }>(sql.raw(SETTING)))[0]?.v),
      ),
    );
    expect(reads).toEqual(['0', '0', '0', '0']);
  });

  it("pg-boss's pool asks for none", async () => {
    await startBoss();
    const { rows } = await boss.getDb().executeSql(SETTING);
    expect(rows[0]?.v).toBe('0');
  });

  it("the rate limiter's store asks for none", async () => {
    const pool = new pg.Pool(storePoolOptions());
    try {
      const { rows } = await pool.query<{ v: string }>(SETTING);
      expect(rows[0]?.v).toBe('0');
    } finally {
      await pool.end();
    }
  });

  it("the chat manager's session connection asks for none", async () => {
    const client = new pg.Client(sessionClientOptions());
    await client.connect();
    try {
      const { rows } = await client.query<{ v: string }>(SETTING);
      expect(rows[0]?.v).toBe('0');
    } finally {
      await client.end();
    }
  });
});
