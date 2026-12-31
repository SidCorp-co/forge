/**
 * @direct-test-of packages/core/src/release-batch/shipped-in.ts
 * @direct-test-of packages/core/src/release-batch/shipped-in-held.ts
 * @direct-test-of packages/core/src/issues/release-evidence.ts
 * @direct-test-of packages/core/src/issues/waiting-for-release.ts
 */

import { randomUUID } from 'node:crypto';
import { ISSUE_MACHINE } from '@forge/contracts/issue-machine';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { waitingForReleaseSql } from '../../src/issues/index.js';
import { sweepAutomaticReleases } from '../../src/release-batch/release-sweep.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestProject,
  createTestUser,
  rows,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';
import { A, C1, C2, markTrailWorld } from '../helpers/mark-trail-world.js';
import {
  releaseWorld,
  seedProductionDeployTrigger,
  stubProbe,
  verdictComment,
} from '../helpers/release-world.js';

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
let token: string;
const fx = releaseWorld(() => ({ projectId, ownerId }));
const { claim } = markTrailWorld();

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
  token = await userToken(ownerId);
  await fx.declareProduction({ baseUrl: 'http://coolify.invalid', targets: [] });
  await seedProductionDeployTrigger(projectId, ownerId, 'on-land');
  stubProbe({});
});

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

async function shipped(version: string, commit: string, cutAgo: number): Promise<string> {
  const id = randomUUID();
  const at = minutesAgo(cutAgo);
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, created_at, release_version,
                               release_released_at, metadata)
    VALUES (${id}, ${projectId}, 'system', 'completed', ${at}::timestamptz, ${at}::timestamptz,
            ${version}, ${at}::timestamptz,
            ${JSON.stringify({ source: 'release-batch', finish: { requestId: randomUUID(), state: 'finished', commit, version: 1 } })}::jsonb)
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

const record = (body: Record<string, unknown>) =>
  api(token, 'POST', `/api/projects/${projectId}/shipped-in-records`, body);

describe('a closed issue recorded as shipped in a release (sid-growth ISS-29)', () => {
  it('stops waiting for a release', async () => {
    const run = await shipped('0.4.0', C1, 60);
    const id = await closedWaiting();
    expect(await waits(id)).toBe(true);

    const sent = await record({ issueId: id, version: '0.4.0', evidence: 'git tag says so' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body).toMatchObject({ version: '0.4.0', runId: run, closed: true });

    const [meta] = await rows<{ closed: string[] | null; roster: string[] | null }>(
      sql`SELECT metadata -> 'rosterClosed' AS closed, release_roster -> 'rosterClosed' AS roster
            FROM pipeline_runs WHERE id = ${run}`,
    );
    expect(meta?.closed, 'rosterClosed on the release').toEqual([id]);
    expect(await waits(id)).toBe(false);
  });
});

describe('a closed issue reopened after the release it is recorded in shipped', () => {
  it('refuses the record by name, so the roster does not answer 201 and keep the issue waiting', async () => {
    const run = await shipped('0.4.0', C1, 60);
    const id = await closedWaiting();
    await db.execute(sql`DELETE FROM kernel_transitions WHERE entity_id = ${id}`);
    await db.execute(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, machine_version,
                                      actor_type, actor_agency, actor_id, source, created_at)
      VALUES ('issue', ${id}, 'awaiting_release', 'closed', ${ISSUE_MACHINE.shapes.length},
              'user', 'agent', ${ownerId}, 'test', ${minutesAgo(90)}::timestamptz),
             ('issue', ${id}, 'closed', 'reopen', ${ISSUE_MACHINE.shapes.length},
              'user', 'agent', ${ownerId}, 'test', ${minutesAgo(50)}::timestamptz),
             ('issue', ${id}, 'reopen', 'in_progress', ${ISSUE_MACHINE.shapes.length},
              'user', 'agent', ${ownerId}, 'test', ${minutesAgo(45)}::timestamptz),
             ('issue', ${id}, 'in_progress', 'awaiting_release', ${ISSUE_MACHINE.shapes.length},
              'user', 'agent', ${ownerId}, 'test', ${minutesAgo(40)}::timestamptz),
             ('issue', ${id}, 'awaiting_release', 'closed', ${ISSUE_MACHINE.shapes.length},
              'user', 'agent', ${ownerId}, 'test', ${minutesAgo(30)}::timestamptz)
    `);

    const sent = await record({ issueId: id, version: '0.4.0', evidence: 'git tag says so' });

    expect(sent.status, JSON.stringify(sent.body)).toBe(422);
    expect(JSON.stringify(sent.body)).toContain('RELEASE_SHIPPED_IN_NOT_HELD');
    const [meta] = await rows<{ closed: string[] | null }>(
      sql`SELECT metadata -> 'rosterClosed' AS closed FROM pipeline_runs WHERE id = ${run}`,
    );
    expect(meta?.closed ?? []).toEqual([]);
    expect(
      await waits(id),
      'the issue still waits for the next cut, never closed into a release that holds none of it',
    ).toBe(true);
  });
});

describe('a shipped-in record over an issue whose live criterion is short (RELEASE_SHIPPED_IN_OWED asks for it)', () => {
  it('is refused as a close refusal naming the criterion, never as an issue that is not waiting', async () => {
    const run = await shipped('0.4.0', C1, 60);
    const id = await fx.judgedRow(A, minutesAgo(120));
    const short = ['criterion: 2', 'verdict: short', `commit: ${A}`, 'evidence: judge.txt'];
    await fx.postVerdict(id, verdictComment([short.join('\n')]), 'judge.txt');

    const sent = await record({ issueId: id, version: '0.4.0', evidence: 'git tag says so' });

    expect(sent.status, JSON.stringify(sent.body)).toBe(422);
    const body = JSON.stringify(sent.body);
    expect(body).toContain('RELEASE_SHIPPED_IN_CLOSE_REFUSED');
    expect(body).toContain('CLOSE_CRITERION_UNPLACED');
    expect(body, 'the issue waits, so the refusal must not say it does not').not.toContain(
      'RELEASE_SHIPPED_IN_NOT_WAITING',
    );
    const [meta] = await rows<{ closed: string[] | null }>(
      sql`SELECT metadata -> 'rosterClosed' AS closed FROM pipeline_runs WHERE id = ${run}`,
    );
    expect(meta?.closed ?? [], 'nothing recorded').toEqual([]);
  });
});

describe('an issue marked before a release was cut that reached the gate only after it (ISS-2378)', () => {
  it('is owed that release, so neither a cut nor the sweep carries it again (ISS-2093)', async () => {
    const id = await fx.judgedRow(A, minutesAgo(120));
    await claim(id, A);
    await shipped('0.4.0', C1, -1);
    await db.execute(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, machine_version,
                                      actor_type, actor_agency, actor_id, source, created_at)
      VALUES ('issue', ${id}, 'in_progress', 'awaiting_release', ${ISSUE_MACHINE.shapes.length},
              'user', 'agent', ${ownerId}, 'test', now() + interval '2 minutes')`);

    const cut = await api(token, 'POST', `/api/projects/${projectId}/release-batches`, {
      issueIds: [id],
    });
    await sweepAutomaticReleases();

    expect(JSON.stringify(cut.body)).toContain('RELEASE_SHIPPED_IN_OWED');
    expect((await fx.holdOf(id))?.reason).toContain('0.4.0');
    expect(await waits(id)).toBe(true);
  });
});
