/**
 * A master working outside a job and outside a declared run is no longer refused the project's
 * testing credentials with no path (ISS-1659, REQ-122 BC-56): it names the credential and the
 * environment, the project's Forge config grants it where that environment names the profile, and
 * the grant is one row of the project's credential audit. A caller that is no master, a profile the
 * environment does not name and an environment left unnamed where several could be, stay refused by
 * name. Fake secret values only. Against real Postgres.
 *
 * @direct-test-of packages/core/src/project-config/testing-secrets.ts
 * @direct-test-of packages/core/src/project-config/master-testing-secrets.ts
 * @direct-test-of packages/core/src/project-config/testing-secrets-routes.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { deviceTokenNameFor } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { projectTestingSecretRefsOfSession } from '../../src/project-config/master-testing-secrets.js';
import { userToken } from '../helpers/api.js';
import {
  codeOf,
  REF,
  secrets,
  seedDeclaredRunWorld,
  VALUE,
  world,
} from '../helpers/declared-run-secrets-world.js';
import { rows } from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

beforeEach(seedDeclaredRunWorld);

const asMaster = (query = 'actor=admin') =>
  secrets(world.boxToken, 'self', `${query}&project=${world.projectId}`);

async function liveMaster(): Promise<string> {
  return (
    await ensureMasterSession({ deviceId: world.box, projectId: world.projectId, name: 'master' })
  ).sessionId;
}

describe('a master with no job and no declared run reads what the project config grants', () => {
  it('is handed the secret of the one environment naming the profile, and the grant is recorded', async () => {
    const session = await liveMaster();
    const res = await asMaster();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      jobId: null,
      master: { session },
      environment: 'stg',
      profileId: 'stg',
      secrets: [{ ref: REF, value: VALUE }],
    });
    const audit = await rows<{ key: string; act: string; detail: Record<string, unknown> }>(sql`
      SELECT key, act, detail FROM project_variable_events WHERE project_id = ${world.projectId} AND act = 'delivered'`);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.key).toBe(REF);
    expect(audit[0]?.detail).toMatchObject({
      testingRead: { reader: 'master', session, profile: 'stg', environment: 'stg' },
    });
    expect(JSON.stringify(audit)).not.toContain(VALUE);
    // the scrubber takes the value back out of what that session posts, after a restart too
    expect(await projectTestingSecretRefsOfSession(session)).toEqual([
      { projectId: world.projectId, refs: [REF] },
    ]);
  });

  it('names the environment it reads where several environments name the profile', async () => {
    await liveMaster();
    await seedProjectDocument(world.projectId, world.ownerId, {
      defaultBranch: 'main',
      promotions: [{ from: 'release/stg', to: 'main', via: 'merge' }],
      environments: {
        stg: {
          tier: 'staging',
          deploysFrom: 'release/stg',
          deployment: { mode: 'external' },
          testing: 'stg',
          url: 'https://stg.example.test',
        },
        live: {
          tier: 'production',
          deploysFrom: 'main',
          deployment: { mode: 'external' },
          testing: 'stg',
          url: 'https://live.example.test',
        },
      } as never,
    });
    const unnamed = await asMaster();
    expect(unnamed.status).toBe(422);
    expect(codeOf(unnamed.body)).toBe('TESTING_SECRETS_ENVIRONMENT_AMBIGUOUS');
    const named = await asMaster('actor=admin&environment=live');
    expect(named.status, JSON.stringify(named.body)).toBe(200);
    expect(named.body).toMatchObject({ environment: 'live' });
  });

  it('is refused by name for an environment that does not name the profile, or is not declared', async () => {
    await liveMaster();
    await seedProjectDocument(world.projectId, world.ownerId, {
      defaultBranch: 'main',
      promotions: [{ from: 'release/stg', to: 'main', via: 'merge' }],
      environments: {
        stg: {
          tier: 'staging',
          deploysFrom: 'release/stg',
          deployment: { mode: 'external' },
          testing: 'stg',
          url: 'https://stg.example.test',
        },
        live: {
          tier: 'production',
          deploysFrom: 'main',
          deployment: { mode: 'external' },
          url: 'https://live.example.test',
        },
      } as never,
    });
    const other = await asMaster('actor=admin&environment=live');
    expect(other.status).toBe(422);
    expect(codeOf(other.body)).toBe('TESTING_PROFILE_NOT_NAMED');
    const gone = await asMaster('actor=admin&environment=nowhere');
    expect(codeOf(gone.body)).toBe('TESTING_ENVIRONMENT_UNDECLARED');
  });
});

describe('what is no master stays refused by name', () => {
  it('a box holding no live master of the project is still no job credential', async () => {
    const res = await asMaster();
    expect(res.status).toBe(403);
    expect(codeOf(res.body)).toBe('TESTING_SECRETS_NOT_A_JOB_CREDENTIAL');
  });

  it('a master naming another project is refused where its credential does not reach it', async () => {
    await liveMaster();
    const res = await secrets(world.boxToken, 'self', `actor=admin&project=${world.otherId}`);
    expect(res.status).toBe(403);
    expect(codeOf(res.body)).toBe('TESTING_SECRETS_NOT_A_JOB_CREDENTIAL');
  });

  it('a personal token reads nothing as a master', async () => {
    await liveMaster();
    const token = await userToken(world.ownerId);
    const res = await secrets(token, 'self', `actor=admin&project=${world.projectId}`);
    expect([401, 403]).toContain(res.status);
  });
});

describe('a master beside a builder job on its box proves itself with a run core issued it', () => {
  async function builderBesideMaster(): Promise<string> {
    const runId = randomUUID();
    await db.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, started_at)
      VALUES (${runId}, ${world.projectId}, 'system', 'running', now())`);
    const [s] = await rows<{ id: string }>(sql`
      INSERT INTO agent_sessions (project_id, device_id, pipeline_run_id, kind, status, started_at, created_at)
      VALUES (${world.projectId}, ${world.box}, ${runId}, 'pipeline', 'running', now(), now())
      RETURNING id`);
    return s?.id ?? '';
  }

  const boundBoxToken = async (): Promise<string> =>
    (
      await mintPat({
        userId: world.ownerId,
        name: `${deviceTokenNameFor(world.box)}-bound`,
        scopes: ['read', 'write'],
        permissions: ['*'],
        boundProjectId: world.projectId,
        onBehalfOf: world.ownerId,
        deviceId: world.box,
      })
    ).plaintext;

  async function masterRun(): Promise<{ runId: string; session: string }> {
    const runId = randomUUID();
    await db.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, metadata)
      VALUES (${runId}, ${world.projectId}, 'system', 'running', now(), '{}'::jsonb)`);
    const [s] = await rows<{ id: string }>(sql`
      INSERT INTO agent_sessions (project_id, device_id, pipeline_run_id, kind, status, started_at, created_at)
      VALUES (${world.projectId}, ${world.box}, ${runId}, 'run_session', 'running', now(), now())
      RETURNING id`);
    return { runId, session: s?.id ?? '' };
  }

  it('a bare job credential is refused by name, naming the declared-run step', async () => {
    await liveMaster();
    await builderBesideMaster();
    const res = await secrets(await boundBoxToken(), 'self', 'actor=admin');
    expect(res.status).toBe(422);
    expect(codeOf(res.body)).toBe('TESTING_SECRETS_JOB_AMBIGUOUS');
    expect(JSON.stringify(res.body)).toContain('forge-runner run declare');
    expect(JSON.stringify(res.body)).toContain('in place of `self`');
  });

  it('a credential that claims the role of master is refused, never widened', async () => {
    await liveMaster();
    await builderBesideMaster();
    const res = await secrets(await boundBoxToken(), 'self', 'actor=admin&as=master');
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).not.toContain(VALUE);
    const audit = await rows(sql`SELECT 1 FROM project_variable_events WHERE act = 'delivered'`);
    expect(audit).toHaveLength(0);
  });

  it('the master declares a run, names its id, and is read as the live master with the grant recorded', async () => {
    const session = await liveMaster();
    await builderBesideMaster();
    const run = await masterRun();
    const res = await secrets(world.boxToken, run.runId, 'actor=admin');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      jobId: null,
      master: { session },
      secrets: [{ value: VALUE }],
    });
    const audit = await rows<{ detail: { testingRead: { run: string } } }>(sql`
      SELECT detail FROM project_variable_events WHERE act = 'delivered'`);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.detail.testingRead.run).toBe(run.runId);
  });

  it('a run over no issue on a box holding no live master is still refused by name', async () => {
    const run = await masterRun();
    const res = await secrets(world.boxToken, run.runId, 'actor=admin');
    expect(res.status).toBe(422);
    expect(codeOf(res.body)).toBe('TESTING_SECRETS_NOT_LANDED');
  });
});
