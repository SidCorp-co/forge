import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { eq, sql } from 'drizzle-orm';
import { fencedSessionCredential, transitionSessions } from '../../src/agent-sessions/index.js';
import { verifyPat } from '../../src/credentials/pat.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { db } from '../../src/db/client.js';
import { withKernelMarker } from '../../src/db/kernel-marker.js';
import { agentSessions } from '../../src/db/schema.js';
import { issueDeviceCredential } from '../../src/devices/credential.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { requeueStaleEpochCheckouts } from '../../src/devices/stale-epoch-requeue.js';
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
// @direct-test-of packages/core/src/devices/stale-epoch-requeue.ts
// @direct-test-of packages/core/src/devices/me-provisions.ts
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

// ISS-1577, the missing half: a checkout minted before the epoch rose is provisioned again by core's
// own sweep, with nobody signed in. Epoch numbers only: no credential is read or printed here.
describe('ISS-1577: a checkout credential below the current epoch is re-minted by the box sweep', () => {
  const runnerStatus = async () =>
    String(
      (
        (await db.execute(
          sql`SELECT provision_status AS s FROM runners WHERE device_id = ${deviceId} AND project_id = ${projectId}`,
        )) as unknown as { s: string }[]
      )[0]?.s,
    );
  const tokenEpoch = async () =>
    Number(
      (
        (await db.execute(
          sql`SELECT grant_epoch AS e FROM personal_access_tokens WHERE device_id = ${deviceId} AND name LIKE 'workspace:%' AND name NOT LIKE '% retired %' AND revoked_at IS NULL`,
        )) as unknown as { e: number }[]
      )[0]?.e,
    );

  it('puts a ready checkout at epoch 2 back in the queue, re-mints it at the current epoch, and leaves a current one alone', async () => {
    await issueWorkspaceCredential({ deviceId, projectId, holderUserId: agentId });
    await db.execute(
      sql`INSERT INTO runners (project_id, type, device_id, name, status, provision_status)
          VALUES (${projectId}, 'claude-code', ${deviceId}, 'box', 'online', 'ready')
          ON CONFLICT DO NOTHING`,
    );
    await db.execute(
      sql`UPDATE runners SET provision_status = 'ready' WHERE device_id = ${deviceId}`,
    );
    // a current credential is no reason to provision again
    expect(await requeueStaleEpochCheckouts(deviceId)).toBe(0);
    expect(await runnerStatus()).toBe('ready');
    await db.execute(
      sql`UPDATE personal_access_tokens SET grant_epoch = 2 WHERE device_id = ${deviceId} AND name LIKE 'workspace:%' AND revoked_at IS NULL`,
    );
    expect(await tokenEpoch()).toBe(2);
    expect(await requeueStaleEpochCheckouts(deviceId)).toBe(1);
    expect(await runnerStatus()).toBe('queued');
    // the provision the sweep then makes mints at the current epoch
    await issueWorkspaceCredential({ deviceId, projectId, holderUserId: agentId });
    expect(await tokenEpoch()).toBe(PAT_GRANT_EPOCH);
  });
});

// ISS-1584: the re-mint above revoked the token a live master still held, so the master was refused
// INVALID_TOKEN until its job ended. Statuses and refusal codes only: no credential is printed.
describe('ISS-1584: a re-mint does not void the token a live session holds', () => {
  const liveOf = async (plaintext: string) => (await verifyPat(plaintext)) !== null;
  const refusedInvalid = async (plaintext: string) =>
    JSON.stringify((await api(plaintext, 'GET', `/api/cases/${randomUUID()}`)).body).includes(
      'INVALID_TOKEN',
    );
  const endSessions = (dev: string) =>
    withKernelMarker(db, (tx) =>
      tx.execute(
        sql`UPDATE agent_sessions SET status = 'completed' WHERE device_id = ${dev} AND status NOT IN ('completed','failed','completed_via_recovery','cancelled_stale','cancelled')`,
      ),
    );

  it('keeps the earlier token working across a re-mint while a session is live; the new one works too', async () => {
    const dev = await createTestDevice(ownerId);
    await issueDeviceCredential({ deviceId: dev, holderUserId: ownerId });
    const earlier = await issueWorkspaceCredential({
      deviceId: dev,
      projectId,
      holderUserId: agentId,
    });
    await ensureMasterSession({ deviceId: dev, projectId, name: 'forge-master' });
    const fresh = await issueWorkspaceCredential({
      deviceId: dev,
      projectId,
      holderUserId: agentId,
    });
    expect(await refusedInvalid(earlier), 'the live session was refused INVALID_TOKEN').toBe(false);
    expect(await liveOf(earlier)).toBe(true);
    expect(await liveOf(fresh)).toBe(true);
    // the new credential is the checkout's: only one live token carries its name
    expect(
      Number(
        (
          (await db.execute(
            sql`SELECT count(*) AS n FROM personal_access_tokens WHERE device_id = ${dev} AND name LIKE 'workspace:%' AND name NOT LIKE '% retired %' AND revoked_at IS NULL`,
          )) as unknown as { n: number }[]
        )[0]?.n,
      ),
    ).toBe(1);
  });

  it('re-mints a checkout with no live session as before: the earlier token is revoked', async () => {
    const dev = await createTestDevice(ownerId);
    await issueDeviceCredential({ deviceId: dev, holderUserId: ownerId });
    const earlier = await issueWorkspaceCredential({
      deviceId: dev,
      projectId,
      holderUserId: agentId,
    });
    const fresh = await issueWorkspaceCredential({
      deviceId: dev,
      projectId,
      holderUserId: agentId,
    });
    expect(await liveOf(earlier)).toBe(false);
    expect(await liveOf(fresh)).toBe(true);
  });

  it('does not keep a retired token alive once no session holds it: the next mint revokes it', async () => {
    const dev = await createTestDevice(ownerId);
    await issueDeviceCredential({ deviceId: dev, holderUserId: ownerId });
    const earlier = await issueWorkspaceCredential({
      deviceId: dev,
      projectId,
      holderUserId: agentId,
    });
    await ensureMasterSession({ deviceId: dev, projectId, name: 'forge-master' });
    await issueWorkspaceCredential({ deviceId: dev, projectId, holderUserId: agentId });
    expect(await liveOf(earlier)).toBe(true);
    await endSessions(dev);
    await issueWorkspaceCredential({ deviceId: dev, projectId, holderUserId: agentId });
    expect(await liveOf(earlier)).toBe(false);
  });

  it('revokes the retired token when the session holding it ends, and refuses it by name', async () => {
    const dev = await createTestDevice(ownerId);
    await issueDeviceCredential({ deviceId: dev, holderUserId: ownerId });
    const earlier = await issueWorkspaceCredential({
      deviceId: dev,
      projectId,
      holderUserId: agentId,
    });
    const { sessionId } = await ensureMasterSession({
      deviceId: dev,
      projectId,
      name: 'forge-master',
    });
    const fresh = await issueWorkspaceCredential({
      deviceId: dev,
      projectId,
      holderUserId: agentId,
    });
    expect(await refusedInvalid(earlier)).toBe(false);
    await db.transaction((tx) =>
      transitionSessions(tx, {
        to: 'completed',
        where: eq(agentSessions.id, sessionId),
        reason: 'test',
        actor: { type: 'system' },
        source: 'iss-1584-test',
      }),
    );
    expect(await liveOf(earlier), 'the retired token outlived its session').toBe(false);
    expect(await refusedInvalid(earlier)).toBe(true);
    // the checkout's own current credential is not the retired one: it keeps working
    expect(await liveOf(fresh)).toBe(true);
  });

  it('bounds a retired token by its own expiry', async () => {
    const dev = await createTestDevice(ownerId);
    await issueDeviceCredential({ deviceId: dev, holderUserId: ownerId });
    await issueWorkspaceCredential({ deviceId: dev, projectId, holderUserId: agentId });
    await ensureMasterSession({ deviceId: dev, projectId, name: 'forge-master' });
    await issueWorkspaceCredential({ deviceId: dev, projectId, holderUserId: agentId });
    const rows = (await db.execute(
      sql`SELECT expires_at IS NOT NULL AND expires_at < now() + interval '8 days' AS bounded FROM personal_access_tokens WHERE device_id = ${dev} AND name LIKE '% retired %' AND revoked_at IS NULL`,
    )) as unknown as { bounded: boolean }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.bounded).toBe(true);
  });
});
