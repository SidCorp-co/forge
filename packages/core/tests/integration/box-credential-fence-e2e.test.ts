/**
 * ISS-2361: a box credential an agent holds was fenced to the agent's memberships at pairing only,
 * so a project bound to the box after it was refused PAT_PROJECT_OUTSIDE_FENCE in every job pane
 * (galewshot's first release, FB-819). The fence now follows the box's bindings and the holder's
 * memberships: a bind widens it in the bind's transaction, an unbind or a membership leaving
 * narrows it, a membership change re-fences it, and a one-off at boot re-fences credentials fenced
 * before a bind could. A person's box credential is never touched.
 */

import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { deviceTokenNameFor } from '../../src/credentials/pat-format.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { db } from '../../src/db/client.js';
import { personalAccessTokens, tokenFenceChanges } from '../../src/db/schema.js';
import { issueDeviceCredential } from '../../src/devices/credential.js';
import { runBoxFenceBackfillOnce } from '../../src/permissions/index.js';
import { addProjectMemberIfAbsent, dropProjectMember } from '../../src/projects/service.js';
import { bindDeviceRunner } from '../../src/runners/project-binding.js';
import { deleteRunner, insertRunner } from '../../src/runners/service.js';
import { deleteProjectRunner } from '../../src/runners/writes.js';
import { api } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  seedOrg,
  truncateAll,
} from '../helpers/factories.js';

let ownerId = '';
let agentId = '';
let orgId = '';
let memberOf = '';
let fresh = '';
let neither = '';
let deviceId = '';
let boxToken = '';

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  orgId = await seedOrg(ownerId);
  agentId = (await createTestUser({ kind: 'agent' })).id;
  // an org admin holds a role on every project of the org, so only the fence decides what it reaches
  await db.execute(
    sql`INSERT INTO organization_members (org_id, user_id, role) VALUES (${orgId}, ${agentId}, 'admin')`,
  );
  memberOf = (await createTestProject(ownerId, { orgId })).id;
  fresh = (await createTestProject(ownerId, { orgId })).id;
  neither = (await createTestProject(ownerId, { orgId })).id;
  await addProjectMember(memberOf, agentId, 'member');
  deviceId = await createTestDevice(agentId);
  boxToken = await issueDeviceCredential({
    deviceId,
    holderUserId: agentId,
    holderIsAgent: true,
    grantEpoch: PAT_GRANT_EPOCH,
  });
});

/** What a job pane on the box hears asking for the project: its status, and the refusal code where refused. */
async function paneCall(projectId: string, token = boxToken) {
  const res = await api(token, 'GET', `/api/projects/${projectId}/runners`);
  const code = (res.body.error as { code?: string } | undefined)?.code ?? res.body.code;
  return { status: res.status, code };
}

const bind = (projectId: string, onDevice = deviceId) =>
  bindDeviceRunner({
    projectId,
    device: { id: onDevice, name: 'box', status: 'online', lastSeenAt: new Date() },
    capabilities: undefined,
    checkout: { repoPath: '/srv/checkout' },
    actor: { type: 'user', id: agentId, agency: 'agent' },
  });

async function fenceOf(token: string) {
  const [row] = await db
    .select({ bound: personalAccessTokens.boundProjectId, ids: personalAccessTokens.projectIds })
    .from(personalAccessTokens)
    .where(eq(personalAccessTokens.name, token));
  return row;
}

describe('a box credential follows the projects its box is bound to (ISS-2361)', () => {
  it('c1: a project bound after pairing answers a job-pane call on the box credential', async () => {
    expect(await paneCall(fresh)).toMatchObject({ status: 403, code: 'PAT_PROJECT_OUTSIDE_FENCE' });

    await bind(fresh);

    expect(await paneCall(fresh)).toEqual({ status: 200, code: undefined });
    expect(await paneCall(memberOf)).toMatchObject({ status: 200 });
  });

  it('c1: a bind through the runners route widens the fence too, and the move is recorded', async () => {
    await insertRunner({
      projectId: fresh,
      type: 'claude-code',
      deviceId,
      name: 'box',
      labels: [],
      capabilities: {},
      config: {},
    });

    expect(await paneCall(fresh)).toMatchObject({ status: 200 });
    const moves = await db.select().from(tokenFenceChanges);
    expect(moves).toHaveLength(1);
    expect(moves[0]?.userId).toBeNull();
    expect([...(moves[0]?.afterProjects ?? [])].sort()).toEqual([memberOf, fresh].sort());
  });

  it('c2: unbinding narrows the fence again, by either unbind route', async () => {
    const runner = await bind(fresh);
    expect(await paneCall(fresh)).toMatchObject({ status: 200 });

    await deleteProjectRunner(fresh, runner?.id as string);

    expect(await paneCall(fresh)).toMatchObject({ status: 403, code: 'PAT_PROJECT_OUTSIDE_FENCE' });

    const again = await bind(fresh);
    await deleteRunner(again?.id as string);
    expect(await paneCall(fresh)).toMatchObject({ status: 403, code: 'PAT_PROJECT_OUTSIDE_FENCE' });
    expect(await paneCall(memberOf)).toMatchObject({ status: 200 });
  });

  it('c2: a membership leaving narrows it, and nothing neither bound nor a membership is reached', async () => {
    await bind(fresh);

    await dropProjectMember(memberOf, agentId);

    expect(await paneCall(memberOf)).toMatchObject({
      status: 403,
      code: 'PAT_PROJECT_OUTSIDE_FENCE',
    });
    expect(await paneCall(fresh)).toMatchObject({ status: 200 });
    expect(await paneCall(neither)).toMatchObject({
      status: 403,
      code: 'PAT_PROJECT_OUTSIDE_FENCE',
    });
  });

  it("c3: a membership joined re-fences the agent's box and org credentials, not its other tokens", async () => {
    const org = await mintPat({
      userId: agentId,
      name: 'agent:planted-handle',
      permissions: ['*'],
      grantEpoch: PAT_GRANT_EPOCH,
      projectIds: [memberOf],
    });
    const checkout = await mintPat({
      userId: agentId,
      name: `workspace:${deviceId}:${memberOf}`,
      permissions: ['*'],
      grantEpoch: PAT_GRANT_EPOCH,
      deviceId,
      boundProjectId: memberOf,
    });

    await addProjectMemberIfAbsent(neither, agentId, 'member');

    expect(await paneCall(neither)).toMatchObject({ status: 200 });
    expect(await paneCall(neither, org.plaintext)).toMatchObject({ status: 200 });
    expect(await paneCall(neither, checkout.plaintext)).toMatchObject({
      status: 403,
      code: 'PAT_PROJECT_OUTSIDE_FENCE',
    });
  });

  it("leaves a person's box credential as it was minted", async () => {
    const personBox = await createTestDevice(ownerId);
    await addProjectMember(fresh, ownerId, 'owner');
    await issueDeviceCredential({ deviceId: personBox, holderUserId: ownerId });
    const before = await fenceOf(deviceTokenNameFor(personBox));

    await bind(fresh, personBox);

    expect(await fenceOf(deviceTokenNameFor(personBox))).toEqual(before);
  });
});

describe('the one-off re-fences box credentials bound before the fix (ISS-2361 c4)', () => {
  it('a binding made before the fix is reached after the backfill, with no re-bind or re-login', async () => {
    await db.execute(sql`DELETE FROM backfill_markers WHERE key = 'box-credential-fence-from-bindings'`);
    // a binding written as the old bind wrote it: the row alone, the credential left as minted
    await bindTestRunner(fresh, deviceId);
    expect(await paneCall(fresh)).toMatchObject({ status: 403, code: 'PAT_PROJECT_OUTSIDE_FENCE' });

    const report = await runBoxFenceBackfillOnce();

    expect(report).toEqual({ holders: 1, refenced: 1, refusals: [] });
    expect(await paneCall(fresh)).toMatchObject({ status: 200 });
    expect(await runBoxFenceBackfillOnce()).toBeNull();
  });

  it('a holder with nothing to move leaves the fence as it was and is counted, not refused', async () => {
    await db.execute(sql`DELETE FROM backfill_markers WHERE key = 'box-credential-fence-from-bindings'`);
    const other = (await createTestUser({ kind: 'agent' })).id;
    await addProjectMember(neither, other, 'member');
    await issueDeviceCredential({
      deviceId: await createTestDevice(other),
      holderUserId: other,
      holderIsAgent: true,
    });

    const report = await runBoxFenceBackfillOnce();

    expect(report?.holders).toBe(2);
    expect(report?.refenced).toBe(0);
  });
});
