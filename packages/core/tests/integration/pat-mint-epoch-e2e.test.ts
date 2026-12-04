import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { fencedSessionCredential } from '../../src/agent-sessions/index.js';
import { verifyPat } from '../../src/credentials/pat.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { issueDeviceCredential } from '../../src/devices/credential.js';
import { issueWorkspaceCredential } from '../../src/devices/workspace-credential.js';
import { api } from '../helpers/api.js';
import {
  addProjectMember,
  createTestDevice,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

// @direct-test-of packages/core/src/agent-sessions/session-credential.ts
// @direct-test-of packages/core/src/devices/workspace-credential.ts
//
// ISS-1577: a credential core mints for an agent is stamped at the menu's CURRENT grant epoch, never
// at the column's default (1) or at the epoch of the pairing that authorised its box. A room agent's
// token minted at 1 was refused `PAT_GRANT_PREDATES_ROUTE` on `/api/forge/feedback` (epoch 2), and a
// checkout token inherited from a device paired at epoch 2 was refused on `/api/cases` (epoch 5), so
// no master could read or answer its cases.

let ownerId = '';
let agentId = '';
let projectId = '';
let deviceId = '';

beforeAll(async () => {
  ownerId = (await createTestUser({ verified: true })).id;
  agentId = (await createTestUser({ kind: 'agent' })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, agentId, 'member');
  deviceId = await createTestDevice(ownerId);
}, 120_000);

const epochOf = async (plaintext: string) => (await verifyPat(plaintext))?.row.grantEpoch;

describe('ISS-1577: the agent credentials core mints carry the current grant epoch', () => {
  it("a room agent's token reaches /api/forge/feedback, not PAT_GRANT_PREDATES_ROUTE", async () => {
    const token = await fencedSessionCredential({
      sessionId: randomUUID(),
      deviceId,
      userId: agentId,
      projectId,
      permissions: ['projects:read'],
    });
    expect(await epochOf(token)).toBe(PAT_GRANT_EPOCH);
    const res = await api(token, 'POST', '/api/forge/feedback', {});
    expect(JSON.stringify(res.body)).not.toContain('PAT_GRANT_PREDATES_ROUTE');
  });

  it('a checkout token of a box paired at epoch 2 reaches GET /api/cases/:id, not PAT_GRANT_PREDATES_ROUTE', async () => {
    await issueDeviceCredential({ deviceId, holderUserId: ownerId, grantEpoch: 2 });
    const token = await issueWorkspaceCredential({ deviceId, projectId, holderUserId: agentId });
    expect(await epochOf(token)).toBe(PAT_GRANT_EPOCH);
    const res = await api(token, 'GET', `/api/cases/${randomUUID()}`);
    expect(JSON.stringify(res.body)).not.toContain('PAT_GRANT_PREDATES_ROUTE');
  });
});
