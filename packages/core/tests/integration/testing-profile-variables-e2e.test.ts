/**
 * A testing profile names a stored variable instead of a copy (REQ-80 r3, BC-7), against real
 * Postgres: a `var://` reference to no variable and a `secret://var/` copy are refused by name, and
 * the judge is answered the variable effective on the environment it judges, from the one store.
 * Split from `environment-variables-e2e.test.ts`, which holds the variables' own doors.
 *
 * @direct-test-of packages/core/src/project-config/testing-secret-values.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import {
  RUN_GROUP_METADATA_KEY,
  RUN_ISSUE_STATUSES_METADATA_KEY,
} from '@forge/contracts/agent-sessions';
import { mintPat } from '../../src/credentials/pat.js';
import { deviceTokenNameFor } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const STG_DB = 'postgres://stg-user:Stg-Pa55word@db.stg.internal/app';
const ALL_DB = 'postgres://all-user:All-Pa55word@db.internal/app';

const world = {
  ownerId: '',
  projectId: '',
  box: '',
  boxToken: '',
  owner: '',
};

async function ok<T = Record<string, unknown>>(r: Promise<{ status: number; body: unknown }>) {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as T;
}

const base = () => `/api/projects/${world.projectId}/variables`;

function add(token: string, body: Record<string, unknown>) {
  return api(token, 'POST', base(), {
    environment: null,
    type: 'secret',
    protected: false,
    ...body,
  });
}

/** ISS-`seq`, landed on `target`. */
async function landedIssue(seq: number, target: string): Promise<string> {
  const { id } = await createTestIssue(world.projectId, world.ownerId, seq, {
    status: 'awaiting_release',
    createdAt: new Date(),
    mergedAt: new Date(),
  });
  await db.execute(sql`UPDATE issues SET merged_target = ${target} WHERE id = ${id}`);
  return id;
}

/** A run the box's master declared over ISS-`seq`; answers the id the box declared it under. */
async function declaredRun(seq: number): Promise<{ boxRunId: string; session: string }> {
  const boxRunId = randomUUID();
  const runId = randomUUID();
  const key = `ISS-${seq}`;
  const metadata = {
    boxRunId,
    [RUN_GROUP_METADATA_KEY]: [key],
    [RUN_ISSUE_STATUSES_METADATA_KEY]: { [key]: 'awaiting_release' },
  };
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, metadata)
    VALUES (${runId}, ${world.projectId}, 'system', 'running', now(), ${JSON.stringify(metadata)}::jsonb)`);
  const [s] = await rows<{ id: string }>(sql`
    INSERT INTO agent_sessions (project_id, device_id, pipeline_run_id, kind, status, started_at, created_at)
    VALUES (${world.projectId}, ${world.box}, ${runId}, 'run_session', 'running', now(), now())
    RETURNING id`);
  if (!s) throw new Error('no run session seeded');
  return { boxRunId, session: s.id };
}

beforeEach(async () => {
  await truncateAll();
  world.ownerId = (await createTestUser({ verified: true })).id;
  world.projectId = (await createTestProject(world.ownerId)).id;
  await addProjectMember(world.projectId, world.ownerId, 'admin');
  world.owner = await userToken(world.ownerId);
  world.box = await createTestDevice(world.ownerId);
  await bindTestRunner(world.projectId, world.box);
  world.boxToken = (
    await mintPat({
      userId: world.ownerId,
      name: deviceTokenNameFor(world.box),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [],
      onBehalfOf: world.ownerId,
      deviceId: world.box,
    })
  ).plaintext;
  await seedProjectDocument(world.projectId, world.ownerId, {
    defaultBranch: 'main',
    promotions: [{ from: 'release/stg', to: 'main', via: 'merge' }],
    environments: {
      stg: {
        tier: 'staging',
        deploysFrom: 'release/stg',
        deployment: { mode: 'external' },
        testing: 'stg',
      },
      production: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
    },
  });
});

describe('a testing profile names a stored variable instead of a copy (BC-7)', () => {
  const profile = (credential: string) => ({
    baseRevision: null,
    document: {
      $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
      version: 1,
      id: 'stg',
      actors: {},
      services: { db: { access: 'readonly', credential } },
      limits: [],
    },
  });

  it('refuses a var:// reference to no variable, and a secret:// copy under the variables store', async () => {
    const unknown = await api(
      world.owner,
      'PUT',
      `/api/projects/${world.projectId}/testing-profiles/stg`,
      profile('var://DATABASE_URL'),
    );
    expect(unknown.status).toBe(422);
    expect(JSON.stringify(unknown.body)).toContain('VARIABLE_REF_UNKNOWN');
    const reserved = await api(
      world.owner,
      'PUT',
      `/api/projects/${world.projectId}/testing-profiles/stg`,
      profile('secret://var/v-anything'),
    );
    expect(JSON.stringify(reserved.body)).toContain('SECRET_SCOPE_RESERVED');
  });

  it('answers the judge the variable effective on the environment it judges, from the one store', async () => {
    await ok(add(world.owner, { key: 'DATABASE_URL', value: ALL_DB }));
    await ok(add(world.owner, { key: 'DATABASE_URL', value: STG_DB, environment: 'stg' }));
    await ok(
      api(
        world.owner,
        'PUT',
        `/api/projects/${world.projectId}/testing-profiles/stg`,
        profile('var://DATABASE_URL'),
      ),
    );
    await landedIssue(30, 'release/stg');
    const run = await declaredRun(30);
    const res = await api(
      world.boxToken,
      'GET',
      `/api/jobs/${run.boxRunId}/testing-profiles/stg/secrets?service=db`,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ secrets: [{ ref: 'var://DATABASE_URL', value: STG_DB }] });
    const copies = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM project_secrets WHERE scope <> 'var'`,
    );
    expect(copies[0]?.n).toBe(0);
  });
});
