/**
 * A master working outside a job and outside a declared run reads the project's environment
 * variables through the variables run door (ISS-1681, REQ-122 BC-56): it was refused
 * TESTING_SECRETS_NOT_A_JOB_CREDENTIAL with no way forward. The project's own config decides what
 * it is given: an unprotected variable of a declared environment is delivered and recorded as the
 * master's read, a protected one stays withheld naming the ruling it lacks, and a box that holds no
 * live master of the project, another project, an undeclared environment and a personal token stay
 * refused by name. Fake secret values only. Against real Postgres.
 *
 * @direct-test-of packages/core/src/project-config/variables-run-door.ts
 * @direct-test-of packages/core/src/project-config/variables-routes.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { agentSessionsPorts } from '../../src/agent-sessions/ports.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { api, userToken } from '../helpers/api.js';
import { codeOf, ok, seedDeclaredRunWorld, world } from '../helpers/declared-run-secrets-world.js';
import { rows } from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const API_KEY = 'sk_test_Mast3r_variable_value';
const PROTECTED = 'sk_live_Pr0tected_master_value';

beforeEach(async () => {
  await seedDeclaredRunWorld();
  await seedProjectDocument(world.projectId, world.ownerId, {
    defaultBranch: 'main',
    environments: {
      stg: { tier: 'staging', deploysFrom: 'release/stg', deployment: { mode: 'external' } },
      production: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
    },
  });
  const owner = await userToken(world.ownerId);
  const add = (body: Record<string, unknown>) =>
    ok(
      api(owner, 'POST', `/api/projects/${world.projectId}/variables`, {
        environment: null,
        type: 'secret',
        protected: false,
        ...body,
      }),
    );
  await add({ key: 'STAGING_API_KEY', value: API_KEY, environment: 'stg' });
  await add({ key: 'STRIPE_KEY', value: PROTECTED, environment: 'production', protected: true });
});

const asMaster = (environment: string, query = '') =>
  api(
    world.boxToken,
    'GET',
    `/api/jobs/self/variables/${environment}?project=${world.projectId}${query}`,
  );

async function liveMaster(): Promise<string> {
  return (
    await ensureMasterSession({ deviceId: world.box, projectId: world.projectId, name: 'master' })
  ).sessionId;
}

describe('a master with no job and no declared run reads what the project config allows', () => {
  it('is handed an unprotected variable, the read is audited as the master and the value scrubbed', async () => {
    const session = await liveMaster();
    const res = await asMaster('stg', '&key=STAGING_API_KEY');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      environment: 'stg',
      run: { kind: 'master', session },
      variables: [{ key: 'STAGING_API_KEY', value: API_KEY }],
    });
    const audit = await rows<{ key: string; detail: Record<string, unknown> }>(
      sql`SELECT key, detail FROM project_variable_events WHERE act = 'delivered'`,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.detail).toMatchObject({
      run: { kind: 'master', session },
      environment: 'stg',
    });
    expect(JSON.stringify(audit)).not.toContain(API_KEY);
    const posted = await agentSessionsPorts().scrubSessionOutput(session, {
      line: `key ${API_KEY}`,
    });
    expect(JSON.stringify(posted)).not.toContain(API_KEY);
  });

  it('lists the environment, leaving a protected variable withheld by name', async () => {
    await liveMaster();
    const res = await asMaster('production');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ variables: [], withheld: ['STRIPE_KEY'] });
    expect(JSON.stringify(res.body)).not.toContain(PROTECTED);
  });

  it('is refused a protected variable by name, naming the ruling it lacks and who gives it', async () => {
    await liveMaster();
    const res = await asMaster('production', '&key=STRIPE_KEY');
    expect([res.status, codeOf(res.body)]).toEqual([403, 'VARIABLE_PROTECTED_WITHHELD']);
    const said = JSON.stringify(res.body);
    expect(said).not.toContain(PROTECTED);
    expect(said).toContain('a person holding project.admin on this project');
  });

  it('is refused an environment the project does not declare, by name', async () => {
    await liveMaster();
    const res = await asMaster('nowhere');
    expect(codeOf(res.body)).toBe('VARIABLE_ENVIRONMENT_UNKNOWN');
  });
});

describe('what is no master stays refused by name', () => {
  it('a box holding no live master of the project is still no job credential, and the refusal names the master read', async () => {
    const res = await asMaster('stg');
    expect(res.status).toBe(403);
    expect(codeOf(res.body)).toBe('TESTING_SECRETS_NOT_A_JOB_CREDENTIAL');
    expect(JSON.stringify(res.body)).toContain('live master of the project');
  });

  it('a master naming another project it holds no master of is refused', async () => {
    await liveMaster();
    const res = await api(
      world.boxToken,
      'GET',
      `/api/jobs/self/variables/stg?project=${world.otherId}`,
    );
    expect(res.status).toBe(403);
    expect(codeOf(res.body)).toBe('TESTING_SECRETS_NOT_A_JOB_CREDENTIAL');
  });

  it('a personal token reads nothing as a master', async () => {
    await liveMaster();
    const token = await userToken(world.ownerId);
    const res = await api(token, 'GET', `/api/jobs/self/variables/stg?project=${world.projectId}`);
    expect([401, 403]).toContain(res.status);
  });

  it('a project that is no uuid is refused as a bad query', async () => {
    await liveMaster();
    const res = await api(world.boxToken, 'GET', '/api/jobs/self/variables/stg?project=nope');
    expect(res.status).toBe(400);
  });
});
