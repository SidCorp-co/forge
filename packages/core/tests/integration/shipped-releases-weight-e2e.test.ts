/**
 * ISS-2299: 600 shipped runs of 16 KB metadata on real Postgres; the bytes the read retains are counted.
 *
 * @direct-test-of packages/core/src/release-batch/shipped-releases.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { withReadMemo } from '../../src/db/read-memo.js';
import { shippedReleaseRuns } from '../../src/release-batch/shipped-releases.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { seedLandedWorld, world } from '../helpers/landed-world.js';

const RUNS = 600;
const PADDING = 'x'.repeat(16 * 1024);
const COMMIT = '62a4ac7cb007502d7285874fe8e6e13337b74f94';

beforeAll(() => {
  testEnv();
}, 120_000);
afterAll(async () => {
  await closeWorld();
});
beforeEach(async () => {
  await seedLandedWorld();
});

describe('the shipped release read weighs what its readers use', () => {
  it('retains no run record beyond the tag keys, whatever the metadata weighs', async () => {
    await db.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, metadata, release_version,
                                 release_released_at, finished_at)
      SELECT gen_random_uuid(), ${world.projectId}::uuid, 'system', 'completed',
             jsonb_build_object('source', 'release-batch', 'issueIds', jsonb_build_array('a' || n::text),
                                'rosterClosed', jsonb_build_array('b' || n::text),
                                'rosterSuperseded', jsonb_build_array('a' || n::text),
                                'finish', jsonb_build_object('state', 'finished', 'commit', ${COMMIT}::text),
                                'tag', jsonb_build_object('state', 'tagged', 'name', 'v1.' || n::text),
                                'padding', ${PADDING}::text),
             '1.' || n::text || '.0', now() + (n::text || ' seconds')::interval, now()
      FROM generate_series(1, ${RUNS}::int) n
    `);
    const runs = await withReadMemo(() => shippedReleaseRuns(world.projectId));
    expect(runs).toHaveLength(RUNS);
    const bytes = Buffer.byteLength(JSON.stringify(runs));
    console.info(`shipped read retains ${bytes} bytes for ${runs.length} runs`);
    expect(bytes, 'a shipped run keeps only what its readers use').toBeLessThan(RUNS * 1024);
    expect(runs[0]?.issueIds).toEqual(['b1']);
    expect(JSON.stringify(runs[0]?.tagRecord)).toContain('v1.1');
  });
});
