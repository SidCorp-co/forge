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

  const reports = (names: string[]) =>
    api(box, 'POST', '/api/devices/heartbeat', { capabilities: { connectors: names } });

  it('warns that a name could not be checked while the bound box has not reported, and holds it as sent', async () => {
    const typo = await declare({ deny: ['claude.ai Asanna'] });
    expect(typo.status, JSON.stringify(typo.body)).toBe(200);
    const warnings = (typo.body as { warnings?: Array<{ code: string; detail: string }> }).warnings;
    expect(warnings?.map((w) => w.code)).toEqual(['CONNECTOR_REPORT_MISSING']);
    expect(warnings?.[0]?.detail).toContain('has not reported');
    expect(await servedToBox()).toEqual({ deny: ['claude.ai Asanna'] });
  });

  it('takes a name the box reported, and refuses the whole write over one it did not, keeping the settings before', async () => {
    expect((await reports(['claude.ai Asana', 'claude.ai Notion'])).status).toBe(200);
    const ok = await declare({ deny: ['claude.ai Asana'] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((ok.body as { warnings?: unknown }).warnings).toBeUndefined();

    const typo = await declare({ deny: ['claude.ai Notion', 'claude.ai Asanna'] });
    expect(typo.status, JSON.stringify(typo.body)).toBe(422);
    const said = JSON.stringify(typo.body);
    expect(said).toContain('CONNECTOR_NAME_UNKNOWN');
    expect(said).toContain('/execution/connectors/deny/1');
    expect(said).toContain('claude.ai Asanna');
    expect(said).toContain('`claude.ai Notion`');
    expect(await servedToBox()).toEqual({ deny: ['claude.ai Asana'] });
  });
});
