/**
 * ISS-2299: the release list read of a project with hundreds of release runs, each run's metadata
 * carrying a 16 KB kept range (`metadata.range`, the commits and files `shipped-range.ts` keeps and
 * reads by its own `metadata -> 'range'`). The read is measured twice on the same rows, once with the
 * range and once without: what it allocates and what it keeps while the request holds it may not grow
 * with a key it never reads. On real Postgres, inside a read memo as a request runs it.
 *
 * @direct-test-of packages/core/src/pipeline/release-runs.ts
 * @direct-test-of packages/core/src/release-batch/version-store.ts
 * @direct-test-of packages/core/src/release-batch/release-read.ts
 */

import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { withReadMemo } from '../../src/db/read-memo.js';
import { listReleases } from '../../src/release-batch/release-list-read.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const RUNS = Number(process.env.RELEASE_WEIGHT_RUNS ?? 600);
const RANGE_BYTES = 16 * 1024;
const PADDING = RUNS * RANGE_BYTES;

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

let projectId = '';

/** Bytes the heap allocated while `fn` ran, garbage included, from V8's sampling heap profiler. */
async function allocatedBy<T>(fn: () => Promise<T>): Promise<{ bytes: number; value: T }> {
  const session = new Session();
  session.connect();
  await session.post('HeapProfiler.enable');
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 1024,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  const value = await fn();
  const { profile } = await session.post('HeapProfiler.stopSampling');
  session.disconnect();
  type Node = { selfSize: number; children: Node[] };
  const sum = (n: Node): number => n.selfSize + n.children.reduce((s, c) => s + sum(c), 0);
  return { bytes: sum(profile.head as Node), value };
}

/** What the heap keeps while a request holds one list read: its read memo, the rows in it included. */
async function retainedBy(): Promise<number> {
  gc();
  const before = process.memoryUsage().heapUsed;
  return withReadMemo(async () => {
    const read = await listReleases(projectId, null);
    gc();
    const held = process.memoryUsage().heapUsed - before;
    expect(read.releases).toHaveLength(RUNS);
    return held;
  });
}

/** One list read as a request runs it: what it allocated, and the least the heap kept of three. */
async function weighList(): Promise<{ allocated: number; retained: number; releases: number }> {
  const { bytes, value } = await allocatedBy(() =>
    withReadMemo(() => listReleases(projectId, null)),
  );
  const kept = [await retainedBy(), await retainedBy(), await retainedBy()];
  return { allocated: bytes, retained: Math.min(...kept), releases: value.releases.length };
}

describe('the release list read weighs only the metadata keys its readers use', () => {
  beforeAll(async () => {
    await truncateAll();
    const ownerId = (await createTestUser({ verified: true })).id;
    projectId = (await createTestProject(ownerId)).id;
    await addProjectMember(projectId, ownerId, 'admin');
    await seedProjectDocument(projectId, ownerId, {
      defaultBranch: 'dev',
      environments: {
        dev: {
          tier: 'production',
          deploysFrom: 'dev',
          deployment: { binding: randomUUID(), trigger: 'on-land' },
          testing: 'dev',
          verification: {
            runtime: [
              {
                type: 'http',
                url: 'https://forge-fixture.example.test/version',
                path: 'sourceCommit',
                identifies: 'source',
              },
            ],
          },
        },
      } as never,
      extra: {
        delivery: { verdictsRequired: false },
        release: { approval: { required: false }, prerelease: { of: '0.4.0', label: 'dev' } },
      } as never,
    });
    await db.execute(sql`
      INSERT INTO issues (project_id, iss_seq, title, status, created_by_id, merged_at,
                          merged_commit_sha, merged_target)
      SELECT ${projectId}, s, 'issue ' || s, 'closed', ${ownerId}, now(), rpad('c' || s, 40, '0'), 'dev'
        FROM generate_series(1, ${RUNS}::int) s`);
    await db.execute(sql`
      INSERT INTO pipeline_runs (project_id, kind, status, started_at, finished_at, metadata,
                                 release_version, release_released_at)
      SELECT ${projectId}, 'system', 'completed', now() - make_interval(mins => (${RUNS}::int - n) * 60),
             now() - make_interval(mins => (${RUNS}::int - n) * 60 - 5),
             jsonb_build_object('source', 'release-batch', 'verification', 'probe',
                                'issueIds', (SELECT jsonb_agg(i.id) FROM issues i
                                             WHERE i.project_id = ${projectId} AND i.iss_seq = n),
                                'naming', jsonb_build_object('name', 'release ' || n, 'summary', 'what it ships'),
                                'finish', jsonb_build_object('state', 'finished',
                                                             'commit', rpad('c' || n, 40, '0'))),
             '0.4.0-dev.' || n, now() - make_interval(mins => (${RUNS}::int - n) * 60 - 5)
        FROM generate_series(1, ${RUNS}::int) n`);
  }, 120_000);

  it(`reads ${RUNS} release runs alike whether or not each keeps a 16 KB range`, async () => {
    // warm: the first read pays for module and statement preparation
    await weighList();
    const lean = await weighList();
    await db.execute(sql`
      UPDATE pipeline_runs
         SET metadata = metadata || jsonb_build_object('range', jsonb_build_object(
               'state', 'read', 'base', rpad('b', 40, '0'), 'head', rpad('h', 40, '0'),
               'commits', repeat('x', ${RANGE_BYTES}::int)))
       WHERE project_id = ${projectId}`);
    await weighList();
    const heavy = await weighList();
    const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
    const said =
      `release list of ${RUNS} runs: allocated ${mb(lean.allocated)} lean, ${mb(heavy.allocated)} with ` +
      `${mb(PADDING)} of ranges; retained ${mb(lean.retained)} lean, ${mb(heavy.retained)} with them`;
    // the figure on the issue is read from here: the suite's console is not the run's
    if (process.env.RELEASE_WEIGHT_OUT) appendFileSync(process.env.RELEASE_WEIGHT_OUT, `${said}\n`);
    expect([lean.releases, heavy.releases]).toEqual([RUNS, RUNS]);
    expect(
      heavy.allocated - lean.allocated,
      `a range the list never reads is never sent to it, whatever it weighs (${said})`,
    ).toBeLessThan(PADDING / 5);
    expect(
      heavy.retained - lean.retained,
      `a request holding the list read keeps no range it never reads (${said})`,
    ).toBeLessThan(PADDING / 10);
  }, 600_000);
});
