/**
 * ISS-2299: release reads re-read every shipped release run with its whole metadata (about 16.5 KB a
 * run on forge), so a busy core allocated about 440 MB/s. The shipped read selects what its readers
 * use: the roster lists the table keeps beside the document, and the two tag keys. Planted: 600
 * shipped runs of 16 KB metadata, against real Postgres; the bytes the answer retains are counted.
 *
 * @direct-test-of packages/core/src/release-batch/shipped-releases.ts
 */

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { withReadMemo } from '../../src/db/read-memo.js';
import { shippedReleaseRuns } from '../../src/release-batch/shipped-releases.js';
import { seedLandedWorld, world } from '../helpers/landed-world.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { afterAll, beforeAll, beforeEach } from 'vitest';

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
    // the whole documents weigh 600 x 16 KB; what a reader uses is a few hundred bytes a run
    expect(bytes, 'a shipped run keeps only what its readers use').toBeLessThan(RUNS * 1024);
    // what the readers use is still there: the roster lists, minus superseded, and the tag
    expect(runs[0]?.issueIds).toEqual(['b1']);
    expect(JSON.stringify(runs[0]?.tagRecord)).toContain('v1.1');
  });
});
