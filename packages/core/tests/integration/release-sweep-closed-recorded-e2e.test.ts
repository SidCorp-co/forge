/**
 * @direct-test-of packages/core/src/release-batch/release-sweep.ts
 * @direct-test-of packages/core/src/release-batch/closed-recorded.ts
 * @direct-test-of packages/core/src/issues/closed-recorded.ts
 */

import { randomUUID } from 'node:crypto';
import { ISSUE_MACHINE } from '@forge/contracts/issue-machine';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { waitingForReleaseSql } from '../../src/issues/index.js';
import { sweepAutomaticReleases } from '../../src/release-batch/release-sweep.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestProject,
  createTestUser,
  rows,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';
import { A, C1, C2, markTrailWorld } from '../helpers/mark-trail-world.js';
import { releaseWorld, seedProductionDeployTrigger, stubProbe } from '../helpers/release-world.js';

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
  resolveSourceHost: async () => ({
    host: 'gitlab.com',
    provider: 'gitlab',
    fullName: 'acme/app',
    compare: async () => 'ahead',
    branchHead: async () => C2,
    readRange: async () => ({ ok: true, complete: true, commits: [] }),
  }),
}));

let projectId: string;
let ownerId: string;
const fx = releaseWorld(() => ({ projectId, ownerId }));
markTrailWorld();

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await fx.declareProduction({ baseUrl: 'http://coolify.invalid', targets: [] });
  await seedProductionDeployTrigger(projectId, ownerId, 'on-land');
  stubProbe({});
});

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

async function shipped(
  version: string,
  commit: string,
  cutAgo: number,
  roster: Record<string, unknown> = {},
): Promise<string> {
  const id = randomUUID();
  const at = minutesAgo(cutAgo);
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, created_at, release_version,
                               release_released_at, metadata)
    VALUES (${id}, ${projectId}, 'system', 'completed', ${at}::timestamptz, ${at}::timestamptz,
            ${version}, ${at}::timestamptz,
            ${JSON.stringify({ source: 'release-batch', finish: { requestId: randomUUID(), state: 'finished', commit, version: 1 }, ...roster })}::jsonb)
  `);
  return id;
}

async function closedWaiting(): Promise<string> {
  const id = await fx.judgedRow(A, minutesAgo(120));
  await seedIssueStatus(id, 'closed');
  await db.execute(sql`
    INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, machine_version,
                                    actor_type, actor_agency, actor_id, source)
    VALUES ('issue', ${id}, 'awaiting_release', 'closed', ${ISSUE_MACHINE.shapes.length},
            'user', 'agent', ${ownerId}, 'test')
  `);
  return id;
}

const waits = async (id: string) =>
  (
    await rows<{ w: boolean }>(
      sql`SELECT ${waitingForReleaseSql(sql`i`)} AS w FROM issues i WHERE i.id = ${id}`,
    )
  )[0]?.w === true;

async function trail(id: string, moves: Array<[string, string, number]>): Promise<void> {
  await db.execute(sql`DELETE FROM kernel_transitions WHERE entity_id = ${id}`);
  for (const [from, to, ago] of moves) {
    await db.execute(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, machine_version,
                                      actor_type, actor_agency, actor_id, source, created_at)
      VALUES ('issue', ${id}, ${from}, ${to}, ${ISSUE_MACHINE.shapes.length},
              'user', 'agent', ${ownerId}, 'test', ${minutesAgo(ago)}::timestamptz)`);
  }
}

describe('the automatic release over a closed issue a shipped release records (ISS-2132)', () => {
  it('does not cut it again, and holds it naming why', async () => {
    const id = await closedWaiting();
    await shipped('0.4.0', C1, 60, { rosterClosed: [id], rosterSuperseded: [id] });
    await trail(id, [['awaiting_release', 'closed', 90]]);
    expect(await waits(id), 'precondition: the issue still waits').toBe(true);

    await sweepAutomaticReleases();

    expect((await fx.holdOf(id))?.code).toBe('RELEASE_SWEEP_CLOSED_RECORDED');
    expect((await fx.stored(id)).claim).toBeNull();
  });

  it('cuts it as before once it was reopened after the record', async () => {
    const id = await closedWaiting();
    await shipped('0.4.0', C1, 60, { rosterClosed: [id] });
    await trail(id, [
      ['awaiting_release', 'closed', 90],
      ['closed', 'reopen', 50],
      ['reopen', 'in_progress', 45],
      ['in_progress', 'awaiting_release', 40],
      ['awaiting_release', 'closed', 30],
    ]);
    expect(await waits(id), 'precondition: the reopened issue waits').toBe(true);

    await sweepAutomaticReleases();

    expect((await fx.holdOf(id))?.code ?? null).not.toBe('RELEASE_SWEEP_CLOSED_RECORDED');
  });
});
