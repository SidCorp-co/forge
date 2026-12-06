/**
 * ISS-1649 (forge, cut 4 of 0.4.0-dev.959, run cf188269, 2026-12-06): the roster froze when the run
 * started at dd5181268; ISS-1639 was marked merged on dev at d2b310946 after that, the cut built its
 * release commit on d2b310946, and the range report refused RELEASE_RANGE_OUTSIDE_ROSTER. dev is never
 * rewritten, so while builders kept landing no head could ever match the frozen roster.
 *
 * The roster is taken at the head the cut builds: an issue marked merged after the roster was read,
 * whose landing the reported head carries, joins it, and the head is read from the range's own
 * commits where nobody can read its ancestry yet (the head is reported before it is pushed). An issue
 * landing after the head was read waits for the next cut and the cut finishes. A re-report on a newer
 * head moves the tag the range owed, while the host has not put it. The ISS-962 refusal of an issue
 * held out of a roster taken after it waited is `release-range-outside-roster-e2e.test.ts`'s.
 *
 * @direct-test-of packages/core/src/release-batch/range-join.ts
 * @direct-test-of packages/core/src/release-batch/range-outside.ts
 * @direct-test-of packages/core/src/release-batch/shipped-range.ts
 * @direct-test-of packages/core/src/release-batch/release-tag.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import type { TransitionActor } from '../../src/issues/index.js';
import { finishReleaseBatch } from '../../src/release-batch/finish.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import { declareProductionDocument, releaseWorld } from '../helpers/release-world.js';

const BASE = 'b0'.repeat(20);
const R1 = 'a1'.repeat(20);
const R2 = 'a2'.repeat(20);
/** ISS-1639's landing: on the branch past the roster's, marked merged after the roster was read. */
const LATE = 'd2b31094'.repeat(5);

const HOLDS: Record<string, readonly string[]> = {
  [BASE]: [BASE],
  [R1]: [BASE, R1],
  [R2]: [BASE, R1, R2],
  [LATE]: [BASE, R1, R2, LATE],
};

const ancestry = vi.hoisted(() => ({ silent: null as string | null }));

vi.mock('../../src/release-batch/ancestry-source.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/release-batch/ancestry-source.js')>()),
  ancestrySourceFor: async () => ({
    kind: 'box',
    why: 'the planted box',
    reader: {
      async ask(pairs: readonly { commit: string; release: string }[]) {
        if (ancestry.silent) return { silent: ancestry.silent };
        return new Map(
          pairs.map((p) => [
            `${p.commit}@${p.release}`,
            HOLDS[p.release] ? HOLDS[p.release]?.includes(p.commit) : { unread: 'no such commit' },
          ]),
        );
      },
      witness: () => ({ via: 'source-host' }),
    },
  }),
}));

let projectId: string;
let ownerId: string;
let token: string;
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  ancestry.silent = null;
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  token = await userToken(ownerId);
  await fx.seedReleaseRunner();
  const bindingId = await fx.declareProduction({}, 'none');
  await declareProductionDocument({ projectId, ownerId, bindingId, probes: 'none' });
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, release_version, release_released_at, metadata)
    VALUES (gen_random_uuid(), ${projectId}, 'system', 'completed', now() - interval '2 days', '0.0.9', now() - interval '2 days',
            ${JSON.stringify({ source: 'release-batch', finish: { requestId: 'r', state: 'finished', commit: BASE, version: 1 } })}::jsonb)
  `);
});

const call = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  api(token, method, `/api/projects/${projectId}${path}`, body);

const actor = (): TransitionActor => ({ type: 'user', id: ownerId, agency: 'agent' });

/** A gate issue landed at `commit`, judged pass there, marked merged `minutesAgo` minutes ago. */
async function landed(commit: string, minutesAgo: number): Promise<string> {
  const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  return fx.judgedRow(commit, at);
}

/** The roster R1, R2 cut as a release batch, read before anything landed past it. */
async function cut() {
  const roster = [await landed(R1, 30), await landed(R2, 20)];
  const r = await call('POST', '/release-batches', { issueIds: roster });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { runId: String(r.body.runId), roster };
}

const commitsTo = (head: string) =>
  (HOLDS[head] ?? [])
    .filter((c) => c !== BASE)
    .map((sha) => ({ sha, subject: `land ${sha.slice(0, 7)}`, paths: [] }));

const report = (runId: string, head: string, extra: Record<string, unknown> = {}) =>
  call('POST', `/release-batches/${runId}/range`, {
    base: BASE,
    head,
    changes: [],
    files: [],
    commits: commitsTo(head),
    ...extra,
  });

async function runMetadata(runId: string) {
  const [row] = await rows<{ metadata: Record<string, unknown> }>(sql`
    SELECT metadata FROM pipeline_runs WHERE id = ${runId}
  `);
  return row?.metadata ?? {};
}

describe('a cut takes its roster at the head it builds (ISS-1649)', () => {
  it('c1: an issue marked merged after the roster was read, under the reported head, joins the roster and the cut carries it', async () => {
    const w = await cut();
    const late = await landed(LATE, 0);

    const r = await report(w.runId, LATE);

    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ state: 'read', head: LATE });
    expect(await fx.stored(late)).toMatchObject({ claim: w.runId, step: 'release' });
    const [key] = await fx.displayIds([late]);
    expect((await runMetadata(w.runId)).rosterJoined).toEqual([
      expect.objectContaining({ issueKey: key, commit: LATE, head: LATE }),
    ]);
    const finished = await finishReleaseBatch(w.runId, actor());
    expect(new Set(finished.closed)).toEqual(new Set([...w.roster, late]));
  });

  it('c1: a head not yet pushed is read from the range own commits, where no ancestry reader can see it', async () => {
    const w = await cut();
    const late = await landed(LATE, 0);
    ancestry.silent = 'origin does not hold the head yet';

    const r = await report(w.runId, LATE);

    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.unchecked).toEqual([]);
    expect(await fx.stored(late)).toMatchObject({ claim: w.runId });
  });

  it('c2: an issue landing after the head was read waits for the next cut, and the cut finishes', async () => {
    const w = await cut();
    expect((await report(w.runId, R2)).status).toBe(200);
    const late = await landed(LATE, 0);

    const finished = await finishReleaseBatch(w.runId, actor());

    expect(new Set(finished.closed)).toEqual(new Set(w.roster));
    expect(await fx.stored(late)).toMatchObject({ status: 'awaiting_release', claim: null });
  });

  it('c2: a re-report on the head the cut merged onto after a landing takes it in and moves the unput tag there', async () => {
    const w = await cut();
    expect((await report(w.runId, R2)).status).toBe(200);
    expect((await runMetadata(w.runId)).tagOwed).toMatchObject({ commit: R2, from: 'range' });
    const late = await landed(LATE, 0);

    const again = await report(w.runId, LATE);

    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await fx.stored(late)).toMatchObject({ claim: w.runId });
    expect((await runMetadata(w.runId)).tagOwed).toMatchObject({ commit: LATE, from: 'range' });
  });

  it('a head carrying a landing claimed by another live run is still refused by name', async () => {
    const w = await cut();
    const late = await landed(LATE, 0);
    await db.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, metadata)
      VALUES ('00000000-0000-4000-8000-000000001649', ${projectId}, 'system', 'running', '{"source":"release-batch"}'::jsonb)
    `);
    await db.execute(sql`
      UPDATE issues SET release_batch_run_id = '00000000-0000-4000-8000-000000001649' WHERE id = ${late}
    `);

    const r = await report(w.runId, LATE);

    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(JSON.stringify(r.body)).toContain('RELEASE_RANGE_OUTSIDE_ROSTER');
  });
});
