/**
 * REQ-142: a project declares which MCP connectors its sessions carry as `execution.connectors` in
 * its document; core checks the shape at the config door and refuses a malformed policy by name, and
 * serves the policy to the runner box on `GET /api/devices/me/runners`, where the runner applies it
 * at the next pane placement. Against real Postgres.
 *
 * @direct-test-of packages/core/src/project-config/connector-policy.ts
 * @direct-test-of packages/core/src/project-config/source.ts
 * @direct-test-of packages/core/src/devices/me-runners.ts
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

let projectId: string;
let owner: string;
let box: string;

beforeEach(async () => {
  await truncateAll();
  const ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  owner = await userToken(ownerId);
  await seedProjectDocument(projectId, ownerId, { environments: {} });
  const deviceId = await createTestDevice(ownerId, { status: 'online' });
  await bindTestRunner(projectId, deviceId);
  box = (await mintPat({ permissions: ['*'], userId: ownerId, name: 'box', deviceId })).plaintext;
});

async function declare(connectors: unknown) {
  const held = (await api(owner, 'GET', `/api/projects/${projectId}/config`)).body as {
    revision: number;
    document: { execution: Record<string, unknown> } & Record<string, unknown>;
  };
  const execution = { ...held.document.execution };
  if (connectors === undefined) delete execution.connectors;
  else execution.connectors = connectors;
  return api(owner, 'PUT', `/api/projects/${projectId}/config`, {
    baseRevision: held.revision,
    document: { ...held.document, execution },
  });
}

const servedToBox = async () => {
  const res = await api(box, 'GET', '/api/devices/me/runners');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const row = (res.body as unknown as Array<{ projectId: string; connectorPolicy: unknown }>).find(
    (r) => r.projectId === projectId,
  );
  expect(row, 'the box is bound to the project').toBeDefined();
  return row?.connectorPolicy;
};

describe('a project connector policy', () => {
  it('is null on the box until the project declares one', async () => {
    expect(await servedToBox()).toBeNull();
  });

  it('is written at the config door and served to the box at once, so the next placement applies it', async () => {
    const written = await declare({ deny: ['claude.ai Slack', 'plugin:*:notion'] });
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    expect(await servedToBox()).toEqual({ deny: ['claude.ai Slack', 'plugin:*:notion'] });

    const changed = await declare({ allow: ['claude.ai Gmail'] });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(await servedToBox()).toEqual({ allow: ['claude.ai Gmail'] });

    const removed = await declare(undefined);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(await servedToBox()).toBeNull();
  });

  it('turns every connector on with an empty deny list, which is a policy and not an absence', async () => {
    expect((await declare({ deny: [] })).status).toBe(200);
    expect(await servedToBox()).toEqual({ deny: [] });
  });

  it.each([
    ['names neither list', {}, 'neither'],
    ['names a list that is not a list', { deny: 'claude.ai Slack' }, 'deny'],
    ['names a key it does not have', { deny: ['a'], block: ['b'] }, 'block'],
    ['holds an empty name', { deny: [''] }, 'deny'],
    ['holds a name twice', { deny: ['a', 'a'] }, 'twice'],
    ['holds a name in both lists', { allow: ['a'], deny: ['a'] }, 'both'],
    ['would switch off the runner server', { deny: ['forge'] }, 'forge'],
    ['would switch it off by pattern', { deny: ['f*'] }, 'forge'],
  ])(
    'refuses a policy that %s, by name, and keeps the document as it was',
    async (_why, policy, says) => {
      const refused = await declare(policy);
      expect(refused.status, JSON.stringify(refused.body)).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(refused.body)).toContain(says);
      expect(JSON.stringify(refused.body)).toContain('connectors');
      expect(await servedToBox()).toBeNull();
    },
  );

  it("names a misspelt connector in the write's reply, holds it as sent, and stays quiet for correct names", async () => {
    const typo = await declare({ deny: ['claude.ai Asanna', 'claude.ai Notion'] });
    expect(typo.status, JSON.stringify(typo.body)).toBe(200);
    const warnings = (typo.body as { warnings?: Array<{ code: string; detail: string }> }).warnings;
    expect(warnings?.map((w) => w.code)).toEqual(['CONNECTOR_NAME_UNKNOWN']);
    expect(warnings?.[0]?.detail).toContain('claude.ai Asana');
    expect(await servedToBox()).toEqual({ deny: ['claude.ai Asanna', 'claude.ai Notion'] });

    for (const ok of [{ deny: ['claude.ai Asana'] }, { deny: [] }]) {
      const r = await declare(ok);
      expect(r.status).toBe(200);
      expect((r.body as { warnings?: unknown }).warnings).toBeUndefined();
    }
    const cased = await declare({ deny: ['claude.ai asana'] });
    expect(JSON.stringify(cased.body)).toContain('only by case');
  });
});
