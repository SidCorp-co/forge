/**
 * An org account set, stored once and read through each declaring project's testing profile (REQ-155
 * BC-13 to BC-15). Against real Postgres.
 *
 * @direct-test-of packages/core/src/project-config/testing-secret-values.ts
 * @direct-test-of packages/core/src/project-config/org-secrets.ts
 * @direct-test-of packages/core/src/project-config/owed-slots.ts
 * @direct-test-of packages/core/src/project-config/look-sign-in.ts
 * @direct-test-of packages/core/src/jobs/job-secret-scrub.ts
 */

import { randomUUID } from 'node:crypto';
import {
  RUN_GROUP_METADATA_KEY,
  RUN_ISSUE_STATUSES_METADATA_KEY,
} from '@forge/contracts/agent-sessions';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { db } from '../../src/db/client.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { encryptSecret } from '../../src/integrations/index.js';
import { recordSecretResolve } from '../../src/jobs/index.js';
import { parseActorSecret } from '../../src/project-config/actor-sign-in.js';
import { lookSignIn } from '../../src/project-config/look-sign-in.js';
import { api, userToken } from '../helpers/api.js';
import { createTestIssue, rows } from '../helpers/factories.js';
import { writeNamedSecret } from '../helpers/named-secret.js';
import {
  events,
  everythingKept,
  log,
  ok,
  refusedAs,
  seedOrgSecretWorld,
  world,
} from '../helpers/org-secrets-world.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const SET = 'org-owner';
const REF = `secret://test/${SET}`;
const account = (password: string) =>
  JSON.stringify({ email: 'judge@acme.test', password, loginRoute: 'POST /api/auth/login' });
const FIRST = account('org-judge-Pa55-Vq8mT3xK');
const SECOND = account('org-judge-Rotated-Hy2nL6wZ');

const setDoor = `/api/orgs/{org}/secrets/test/${SET}`;
const storeSet = (value: string, token = world.orgAdmin) =>
  api(token, 'PUT', setDoor.replace('{org}', world.orgId), { value });
const declareSet = (projectId: string) =>
  api(world.projectAdmin, 'PUT', `/api/projects/${projectId}/org-secrets/test/${SET}`);

const profile = {
  $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
  version: 1,
  id: 'stg',
  actors: { owner: { role: 'org-owner', credential: REF } },
  services: {},
  limits: [],
};

async function judgesWithTheSet(id: string): Promise<Record<string, unknown>> {
  await seedProjectDocument(id, world.ownerId, {
    defaultBranch: 'main',
    promotions: [{ from: 'release/stg', to: 'main', via: 'merge' }],
    environments: {
      stg: {
        tier: 'staging',
        deploysFrom: 'release/stg',
        deployment: { mode: 'external' },
        url: 'https://stg.acme.test',
        testing: 'stg',
      },
      production: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
    },
  });
  const owner = await userToken(world.ownerId);
  return ok(
    api(owner, 'PUT', `/api/projects/${id}/testing-profiles/stg`, {
      baseRevision: null,
      document: profile,
    }),
  );
}

async function judgeRun(projectId: string): Promise<string> {
  const { id: issueId } = await createTestIssue(projectId, world.ownerId, 7, {
    status: 'awaiting_release',
    createdAt: new Date(),
    mergedAt: new Date(),
  });
  await db.execute(sql`UPDATE issues SET merged_target = 'release/stg' WHERE id = ${issueId}`);
  const boxRunId = randomUUID();
  const runId = randomUUID();
  const metadata = {
    boxRunId,
    [RUN_GROUP_METADATA_KEY]: ['ISS-7'],
    [RUN_ISSUE_STATUSES_METADATA_KEY]: { 'ISS-7': 'awaiting_release' },
  };
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, metadata)
    VALUES (${runId}, ${projectId}, 'system', 'running', now(), ${JSON.stringify(metadata)}::jsonb)`);
  await db.execute(sql`
    INSERT INTO agent_sessions (project_id, device_id, pipeline_run_id, kind, status, started_at, created_at)
    VALUES (${projectId}, ${world.box}, ${runId}, 'run_session', 'running', now(), now())`);
  return boxRunId;
}

const judgeReads = (run: string) =>
  api(world.boxToken, 'GET', `/api/jobs/${run}/testing-profiles/stg/secrets?actor=owner`);
const masterReads = (projectId: string) =>
  api(
    world.boxToken,
    'GET',
    `/api/jobs/self/testing-profiles/stg/secrets?actor=owner&environment=stg&project=${projectId}`,
  );

/** A job on the box that resolved `ref`, printing each of `lines` as the box posts them; what is stored. */
async function jobPrints(projectId: string, ref: string, lines: string[]): Promise<string> {
  const runId = randomUUID();
  const jobId = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status)
    VALUES (${runId}, ${projectId}, 'interactive', 'running')`);
  await db.execute(sql`
    INSERT INTO jobs (id, project_id, pipeline_run_id, created_by, type, status, device_id, payload, dispatched_at)
    VALUES (${jobId}, ${projectId}, ${runId}, ${world.ownerId}, 'smoke', 'dispatched', ${world.box}, '{}'::jsonb, now())`);
  await recordSecretResolve(jobId, {
    environment: 'stg',
    profile: 'stg',
    refs: [ref],
    tokenId: randomUUID(),
    deviceId: world.box,
  });
  await ok(
    api(world.boxToken, 'POST', `/api/jobs/${jobId}/events`, {
      events: lines.map((text) => ({ kind: 'stdout', data: { text } })),
    }),
  );
  const stored = await rows<{ data: { text: string } }>(
    sql`SELECT data FROM job_events WHERE job_id = ${jobId} AND kind = 'stdout' ORDER BY seq`,
  );
  return stored.map((r) => r.data.text).join('\n');
}

const setValue = (body: unknown) =>
  (body as { secrets: { ref: string; value: string }[] }).secrets.find((s) => s.ref === REF)?.value;

beforeEach(async () => {
  await seedOrgSecretWorld();
  await ensureMasterSession({ deviceId: world.box, projectId: world.a, name: 'master' });
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
    String(input instanceof Request ? input.url : input).startsWith('https://stg.acme.test')
      ? Response.json({ token: 'stand-in-session' })
      : real(input, init),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('an org account set, stored once and signed in with by each declaring project', () => {
  it('c1: two projects declare the one set; a master in one and a judge in the other read it, and neither stores a value', async () => {
    const stored = await ok<{ kind: string }>(storeSet(FIRST));
    expect(stored.kind).toBe('account-set');
    await ok(declareSet(world.a));
    await ok(declareSet(world.b));
    for (const id of [world.a, world.b]) {
      const written = await judgesWithTheSet(id);
      expect(JSON.stringify(written)).not.toContain('TESTING_SECRET_OWED');
    }
    const byMaster = await masterReads(world.a);
    expect(byMaster.status, JSON.stringify(byMaster.body)).toBe(200);
    expect(setValue(byMaster.body)).toBe(FIRST);
    const byJudge = await judgeReads(await judgeRun(world.b));
    expect(byJudge.status, JSON.stringify(byJudge.body)).toBe(200);
    expect(setValue(byJudge.body)).toBe(FIRST);
    expect('secret' in parseActorSecret(setValue(byJudge.body) ?? '')).toBe(true);
    expect(await rows(sql`SELECT 1 FROM project_secrets`)).toEqual([]);
  });

  it('c1: a project of the org that has not declared the set reads nothing, though its profile names it', async () => {
    await ok(storeSet(FIRST));
    await judgesWithTheSet(world.undeclared);
    await ensureMasterSession({ deviceId: world.box, projectId: world.undeclared, name: 'master' });
    const res = await masterReads(world.undeclared);
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('SECRET_VALUE_MISSING');
    expect(JSON.stringify(res.body)).not.toContain('org-judge-');
  });

  it('c2: each read is audited on its project and run with no value, and a change reaches the next read', async () => {
    await ok(storeSet(FIRST));
    await ok(declareSet(world.a));
    await ok(declareSet(world.b));
    await judgesWithTheSet(world.a);
    await judgesWithTheSet(world.b);
    const [{ id: setId } = { id: '' }] = await rows<{ id: string }>(
      sql`SELECT id FROM org_secrets WHERE scope = 'test' AND name = ${SET}`,
    );
    await ok(masterReads(world.a));
    const run = await judgeRun(world.b);
    await ok(judgeReads(run));
    await ok(storeSet(SECOND));
    expect(setValue(await ok(masterReads(world.a)))).toBe(SECOND);
    expect(setValue(await ok(judgeReads(run)))).toBe(SECOND);

    vi.stubGlobal('fetch', async () => new Response('{}', { status: 401 }));
    const by = { userId: world.ownerId, agency: 'agent' as const };
    const look = await lookSignIn(world.a, 'stg', 'owner', by, 'look');
    expect(JSON.stringify(look)).not.toContain('org-judge-');

    const delivered = async (projectId: string) =>
      (await events(projectId)).filter(
        (e) => e.act === 'delivered' && e.key === REF && !('signIn' in e.detail),
      );
    const onA = await delivered(world.a);
    const onB = await delivered(world.b);
    expect(onA).toHaveLength(3);
    expect(onB).toHaveLength(2);
    const signedIn = onA.filter((e) => 'signedIn' in e.detail);
    expect(signedIn.map((e) => e.detail)).toEqual([
      {
        signedIn: { actor: 'owner', profile: 'stg', via: 'look' },
        shared: { orgSecretId: setId },
      },
    ]);
    for (const e of onA.filter((x) => !('signedIn' in x.detail))) {
      expect(e.detail).toMatchObject({
        shared: { orgSecretId: setId },
        testingRead: { reader: 'master', profile: 'stg', environment: 'stg' },
      });
    }
    for (const e of onB) {
      expect(e.detail).toMatchObject({
        shared: { orgSecretId: setId },
        testingRead: { reader: 'run', profile: 'stg' },
      });
      expect((e.detail.testingRead as { run?: string }).run).toBeTruthy();
    }
    expect(await delivered(world.undeclared)).toEqual([]);
    for (const value of [FIRST, SECOND]) {
      expect(await everythingKept()).not.toContain(value);
      expect(log.lines.join('\n')).not.toContain(value);
    }
  });

  it('c3: declaring the set moves and changes no secret a project stores; a project holding the name is refused', async () => {
    await ok(storeSet(FIRST));
    await ok(
      writeNamedSecret(
        world.projectAdmin,
        world.a,
        'test',
        'own-admin',
        account('own-Pa55-aaaaaaaa'),
      ),
    );
    await ok(
      writeNamedSecret(world.projectAdmin, world.b, 'test', SET, account('own-Pa55-bbbbbbbb')),
    );
    const before = await rows(
      sql`SELECT project_id, scope, name, encode(value_enc, 'hex') AS enc, updated_at FROM project_secrets ORDER BY project_id, name`,
    );
    await ok(declareSet(world.a));
    await refusedAs(declareSet(world.b), 409, 'ORG_SECRET_NAME_HELD');
    const after = await rows(
      sql`SELECT project_id, scope, name, encode(value_enc, 'hex') AS enc, updated_at FROM project_secrets ORDER BY project_id, name`,
    );
    expect(after).toEqual(before);
    expect(await rows(sql`SELECT 1 FROM org_secret_declarations`)).toHaveLength(1);
  });

  it('c3: a brand or social account is not taken as a set, and a set is never handed out for acting', async () => {
    const social = JSON.stringify({ username: 'acme-brand', password: 'brand-Pa55-Kd9sW2' });
    const token = JSON.stringify({ apiKey: 'social-api-key-Zr4tP8qL1m' });
    for (const value of [social, token, 'plain-password-Ju7nB3vC']) {
      const said = await refusedAs(storeSet(value), 422, 'ORG_ACCOUNT_SET_NOT_A_SIGN_IN');
      expect(said).toContain('brand or social');
      expect(said).not.toContain('Pa55');
      expect(said).not.toContain('api-key');
    }
    expect(await rows(sql`SELECT 1 FROM org_secrets`)).toEqual([]);

    await ok(storeSet(FIRST));
    await ok(declareSet(world.a));
    const owner = await userToken(world.ownerId);
    const held = await ok<{ revision: number; document: Record<string, unknown> }>(
      api(owner, 'GET', `/api/projects/${world.a}/config`),
    );
    await ok(
      api(owner, 'PUT', `/api/projects/${world.a}/config`, {
        baseRevision: held.revision,
        document: { ...held.document, actingSecrets: [{ secret: REF, readers: ['master'] }] },
      }),
    );
    const res = await api(
      world.boxToken,
      'GET',
      `/api/projects/${world.a}/acting-secrets/test/${SET}`,
    );
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('ACTING_SECRET_ORG_ACCOUNT_SET');
    expect(JSON.stringify(res.body)).not.toContain('org-judge-');
  });
});

describe('a test account in job output (ISS-2413 c4)', () => {
  it('c4: a job printing an account field by field has each one masked, its route and plain words kept', async () => {
    const own = {
      email: 'own-judge@acme.test',
      password: 'own-Pa55-Xw3kR7tL',
      loginRoute: 'POST /api/auth/login',
    };
    await ok(
      writeNamedSecret(world.projectAdmin, world.a, 'test', 'own-admin', JSON.stringify(own)),
    );
    await ok(storeSet(FIRST));
    await ok(declareSet(world.b));
    const org = JSON.parse(FIRST) as typeof own;
    for (const [projectId, ref, held] of [
      [world.a, 'secret://test/own-admin', own],
      [world.b, REF, org],
    ] as const) {
      const whole = JSON.stringify(held);
      const printed = await jobPrints(projectId, ref, [
        `password ${held.password}`,
        held.email,
        held.password,
        whole,
        `signing in at ${held.loginRoute}`,
        `${held.email}:${held.password}`,
        Buffer.from(`${held.email}:${held.password}`).toString('base64'),
        'the judge signed in and judged the page',
      ]);
      const basic = Buffer.from(`${held.email}:${held.password}`).toString('base64');
      for (const value of [held.password, held.email, whole, basic]) {
        expect.soft(printed, ref).not.toContain(value);
      }
      expect(printed, ref).toContain('signing in at POST /api/auth/login');
      expect(printed, ref).toContain('the judge signed in and judged the page');
    }
  });
  it('c4: an account with a field too short to scrub is refused at the store, and one stored before is not handed out', async () => {
    const short = JSON.stringify({
      email: 'judge@acme.test',
      password: 'Pa5s1',
      loginRoute: 'POST /api/auth/login',
    });
    const org = await refusedAs(storeSet(short), 422, 'ORG_SECRET_TOO_SHORT');
    expect(org).toContain('`password`');
    const own = await writeNamedSecret(world.projectAdmin, world.a, 'test', 'own-short', short);
    expect(own.status).toBe(422);
    expect(JSON.stringify(own.body)).toContain('SECRET_FIELD_TOO_SHORT_TO_SCRUB');
    for (const said of [org, JSON.stringify(own.body)]) expect(said).not.toContain('Pa5s1');
    expect(await rows(sql`SELECT 1 FROM project_secrets`)).toEqual([]);

    await ok(storeSet(FIRST));
    await ok(declareSet(world.a));
    await judgesWithTheSet(world.a);
    const valueEnc = encryptSecret(short);
    await db.execute(sql`UPDATE org_secrets SET value_enc = ${valueEnc} WHERE name = ${SET}`);
    const read = await masterReads(world.a);
    expect(read.status).toBe(422);
    expect(JSON.stringify(read.body)).toContain('SECRET_TOO_SHORT_TO_SCRUB');
    expect(JSON.stringify(read.body)).not.toContain('Pa5s1');
  });
});
