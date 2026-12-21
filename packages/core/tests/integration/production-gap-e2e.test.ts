import { beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';
import { seedDeployBinding, seedProjectDocument } from '../helpers/release-world.js';

// ISS-1488: a project that deploys through a binding but declares no production environment is
// accepted, and named: a warning on the config write and a line in the project's status, from one
// predicate. It is never refused, and the environment is never declared for the project.
// @direct-test-of packages/core/src/project-config/production-gap.ts
// @direct-test-of packages/core/src/project-config/service.ts
// @direct-test-of packages/core/src/project-status/read.ts
// @direct-test-of packages/core/src/project-status/deploy-gap.ts

type Held = { revision: number; document: Record<string, unknown> };
type Warning = { code: string; path: string; detail: string };

describe('a deploy binding with no production environment is named', () => {
  let token = '';
  let projectId = '';
  let bindingId = '';

  const held = async (): Promise<Held> =>
    (await api(token, 'GET', `/api/projects/${projectId}/config`)).body as Held;
  const put = (revision: number, document: Record<string, unknown>) =>
    api(token, 'PUT', `/api/projects/${projectId}/config`, { baseRevision: revision, document });
  const status = async () =>
    (await api(token, 'GET', `/api/projects/${projectId}/status`)).body as {
      deployGap?: { code: string; detail: string; says: { detail: { key: string } } };
    };

  beforeAll(async () => {
    const owner = await createTestUser({ verified: true });
    const project = await createTestProject(owner.id);
    await addProjectMember(project.id, owner.id, 'owner');
    projectId = project.id;
    await seedProjectDocument(projectId, owner.id, { environments: {} });
    bindingId = await seedDeployBinding(projectId, owner.id);
    token = await userToken(owner.id);
  }, 120_000);

  it('accepts a write with environments {} and warns, naming what to declare', async () => {
    const before = await held();
    const res = await put(before.revision, before.document);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const warnings = (res.body as { warnings?: Warning[] }).warnings ?? [];
    expect(warnings.map((w) => w.code)).toEqual(['PRODUCTION_ENVIRONMENT_NOT_DECLARED']);
    expect(warnings[0]?.path).toBe('/environments');
    expect(warnings[0]?.detail).toContain('no environment has the production tier');
    expect((await held()).document.environments).toEqual({});
  });

  it('names the same gap in the status read', async () => {
    const gap = (await status()).deployGap;
    expect(gap?.code).toBe('PRODUCTION_ENVIRONMENT_NOT_DECLARED');
    expect(gap?.detail).toContain('no environment has the production tier');
    expect(gap?.says.detail.key).toBe('standing.config.noProductionEnvironment');
  });

  it('gives neither once production is declared', async () => {
    const before = await held();
    const res = await put(before.revision, {
      ...before.document,
      environments: {
        live: {
          tier: 'production',
          deploysFrom: 'main',
          deployment: { binding: bindingId, trigger: 'on-request' },
          verification: {
            runtime: [
              {
                type: 'http',
                url: 'https://probe.example.test',
                path: 'commit',
                identifies: 'source',
              },
            ],
          },
        },
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body as { warnings?: Warning[] }).warnings).toBeUndefined();
    expect((await status()).deployGap).toBeUndefined();
  });
});
