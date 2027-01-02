import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { deviceTokenNameFor, workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { provideSupportPorts } from '../../src/support-ports.js';
import { api } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

// @direct-test-of packages/core/src/support/tier-approval.ts
// @direct-test-of packages/core/src/support/names-the-act.ts
// @direct-test-of packages/core/src/project-config/tier-approvals.ts
// @direct-test-of packages/core/src/servers/approvers.ts
// ISS-2418 c4: where a project's own tier policy holds an act, a person's yes in a room, recorded by
// any agent of the project, approves the one held act it names, once; anything else is refused.

const w = new SupportWorld();
let chat: StandInRocketChat;
let agentToken = '';

const recorded = (id: string) =>
  rows(sql`SELECT 1 FROM support_actions WHERE external_id = ${id} AND kind = 'message_in'`);

async function said(who: typeof chat.alice, text: string): Promise<string> {
  const id = await chat.say(who, text);
  await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
  return id;
}

const approve = (
  message: string,
  resource: { kind: string; name: string },
  act: 'configure' | 'write' = 'configure',
) =>
  api(agentToken, 'POST', `/api/projects/${w.projectId}/support/tier-approvals`, {
    rid: chat.rid,
    thread: message,
    message,
    act,
    resource,
  });
const profile = (id = 'prod') =>
  api(agentToken, 'PUT', `/api/projects/${w.projectId}/testing-profiles/${id}`, {
    baseRevision: null,
    document: {
      $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
      version: 1,
      id,
      actors: {},
      services: {},
      limits: [],
    },
  });
const orderTtl = (key = 'ORDER_TTL') =>
  api(agentToken, 'POST', `/api/projects/${w.projectId}/variables`, {
    key,
    value: '30',
    environment: 'production',
    secret: false,
    protected: false,
  });

beforeAll(async () => {
  provideSupportPorts();
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  // alice is a project admin in Forge; bob is a viewer
  const admin = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, admin, 'admin');
  const viewer = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, viewer, 'viewer');
  const namespace = new URL(chat.serverUrl).host;
  for (const [member, userId] of [
    [chat.alice, admin],
    [chat.bob, viewer],
  ] as const) {
    await db.execute(sql`
      INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
      VALUES ('rocketchat', ${namespace}, ${member.userId}, ${member.username}, ${userId}, 'channel_email_match')`);
  }
  await w.bindTarget({
    rids: [chat.rid],
    masterVoice: {
      projects: [slug],
      readers: 'users',
      grants: { abilities: [], owner: chat.alice.userId },
    },
  });
  await seedProjectDocument(w.projectId, w.ownerId, {
    defaultBranch: 'dev',
    environments: {
      stg: { tier: 'staging', deploysFrom: 'release/stg', deployment: { mode: 'external' } },
      production: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
    },
  });
  // the master's own credential and its box, as the room it voices is served
  await mintPat({
    userId: w.ownerId,
    name: 'forge-master',
    scopes: ['read', 'write'],
    permissions: ['*'],
    projectIds: [w.projectId],
    onBehalfOf: w.ownerId,
  });
  const runBox = await createTestDevice(w.ownerId);
  await bindTestRunner(w.projectId, runBox);
  await mintPat({
    userId: w.ownerId,
    name: deviceTokenNameFor(runBox),
    scopes: ['read', 'write'],
    permissions: ['*'],
    projectIds: [],
    onBehalfOf: w.ownerId,
    deviceId: runBox,
  });
  // an agent of this project and another, so it is not taken for the project's handle, which is the
  // agent of this project alone (`conversations/handles.ts:existingProjectHandle`)
  const agent = await createTestUser({ kind: 'agent' });
  await addProjectMember(w.projectId, agent.id, 'member');
  await addProjectMember((await createTestProject(w.ownerId)).id, agent.id, 'member');
  await ensureMasterSession({ deviceId: runBox, projectId: w.projectId, name: 'forge-master' });
  agentToken = (
    await mintPat({
      userId: agent.id,
      name: workspaceTokenNameFor(runBox, w.projectId),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [w.projectId],
      deviceId: runBox,
    })
  ).plaintext;
  await seedTierPolicy(w.projectId, { allows: { production: { configure: 'approval' } } });
}, 120_000);

afterAll(() => w.stop());

describe("a person's word in the room approves the tier act it names", () => {
  it('opens testing profile prod and ORDER_TTL on production on an admin’s word, each act recorded with it', async () => {
    expect(refusalCodes((await profile()).body)).toEqual(['TIER_ACT_EXCEEDS']);
    expect(refusalCodes((await orderTtl()).body)).toEqual(['TIER_ACT_EXCEEDS']);
    const word = await said(
      chat.alice,
      'ok, cập nhật testing profile prod và ORDER_TTL = 30 trên production',
    );
    for (const resource of [
      { kind: 'testing-profile', name: 'prod' },
      { kind: 'variable', name: 'ORDER_TTL' },
    ]) {
      const out = await approve(word, resource);
      expect(out.status, JSON.stringify(out.body)).toBe(201);
    }
    const written = await profile();
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    const ttl = await orderTtl();
    expect(ttl.status, JSON.stringify(ttl.body)).toBe(201);
    const acts = await rows<{ door: string; detail: Record<string, string> }>(
      sql`SELECT door, detail FROM production_acts WHERE project_id = ${w.projectId}::uuid`,
    );
    expect(acts.find((a) => a.door === 'testing-profile.write')?.detail.message).toBe(word);
    expect(acts.some((a) => a.door.startsWith('variables') && a.detail.key === 'ORDER_TTL')).toBe(
      true,
    );
  });

  it('refuses a message naming no act, a writer without the role and an unknown message, by name', async () => {
    const lunch = await said(chat.alice, 'trưa nay ăn gì nhỉ?');
    expect(
      refusalCodes((await approve(lunch, { kind: 'database', name: 'production' })).body),
    ).toEqual(['SUPPORT_TIER_APPROVAL_MESSAGE_IS_A_QUESTION']);
    const viewer = await said(chat.bob, 'ok cập nhật testing profile prod');
    expect(
      refusalCodes((await approve(viewer, { kind: 'testing-profile', name: 'prod' })).body),
    ).toEqual(['SUPPORT_TIER_APPROVAL_AUTHOR_LACKS_ROLE']);
    expect(
      refusalCodes((await approve('nope', { kind: 'testing-profile', name: 'prod' })).body),
    ).toEqual(['SUPPORT_TIER_APPROVAL_MESSAGE_UNKNOWN']);
  });

  it('(1202’s judge) a word recorded as another kind opens nothing of the kind the act takes', async () => {
    const bob = await rows<{ user_id: string }>(sql`
      SELECT user_id FROM assistant_speaker_links WHERE external_id = ${chat.bob.userId}`);
    const bobId = bob[0]?.user_id ?? '';
    await db.execute(sql`
      UPDATE project_members SET role = 'member', grants = ARRAY['env.manage']::text[]
       WHERE project_id = ${w.projectId} AND user_id = ${bobId}`);
    try {
      expect(refusalCodes((await profile('prod2')).body)).toEqual(['TIER_ACT_EXCEEDS']);
      const word = await said(chat.bob, 'ok, ghi prod2');
      expect(
        refusalCodes((await approve(word, { kind: 'testing-profile', name: 'prod2' })).body),
      ).toEqual(['SUPPORT_TIER_APPROVAL_AUTHOR_LACKS_ROLE']);
      const asVariable = await approve(word, { kind: 'variable', name: 'prod2' });
      expect(refusalCodes(asVariable.body), JSON.stringify(asVariable.body)).toEqual([
        'SUPPORT_TIER_APPROVAL_NOTHING_HELD',
      ]);
      const written = await profile('prod2');
      expect(refusalCodes(written.body), JSON.stringify(written.body)).toEqual([
        'TIER_ACT_EXCEEDS',
      ]);
    } finally {
      await db.execute(sql`
        UPDATE project_members SET role = 'viewer', grants = ARRAY[]::text[]
         WHERE project_id = ${w.projectId} AND user_id = ${bobId}`);
    }
  });

  it('(1202’s judge) a question that mentions production approves nothing there', async () => {
    const asked = await said(chat.alice, 'production có chậm không? is production slow?');
    expect(
      refusalCodes((await approve(asked, { kind: 'environment', name: 'production' })).body),
    ).toEqual(['SUPPORT_TIER_APPROVAL_MESSAGE_IS_A_QUESTION']);
    expect(refusalCodes((await orderTtl('CART_TTL')).body)).toEqual(['TIER_ACT_EXCEEDS']);
  });
});

describe("(1204's judge) a word approves only a yes to the one held act it names, once", () => {
  it('(1204’s judge) a refusal, a wait, a complaint or a question without its mark approves nothing', async () => {
    expect(refusalCodes((await orderTtl('CART_TTL')).body)).toEqual(['TIER_ACT_EXCEEDS']);
    for (const [text, code] of [
      ['no, do not change production yet', 'SUPPORT_TIER_APPROVAL_MESSAGE_NOT_A_YES'],
      ['đừng đụng production, tôi chưa đồng ý', 'SUPPORT_TIER_APPROVAL_MESSAGE_NOT_A_YES'],
      ['đừng đổi gì trên production nhé', 'SUPPORT_TIER_APPROVAL_MESSAGE_NOT_A_YES'],
      ['production is slow', 'SUPPORT_TIER_APPROVAL_MESSAGE_NOT_A_YES'],
      ['production chậm quá', 'SUPPORT_TIER_APPROVAL_MESSAGE_NOT_A_YES'],
      ['production có chậm không', 'SUPPORT_TIER_APPROVAL_MESSAGE_IS_A_QUESTION'],
      ['is production down', 'SUPPORT_TIER_APPROVAL_MESSAGE_IS_A_QUESTION'],
    ] as const) {
      const message = await said(chat.alice, text);
      const out = await approve(message, { kind: 'environment', name: 'production' });
      expect(refusalCodes(out.body), text).toEqual([code]);
    }
    expect(refusalCodes((await orderTtl('CART_TTL')).body)).toEqual(['TIER_ACT_EXCEEDS']);
  });

  it('(1204’s judge) a yes answers only the act held before it, once, and opens no other key', async () => {
    const early = await said(chat.alice, 'ok, ghi ZONE_TTL trên production');
    expect(refusalCodes((await orderTtl('ZONE_TTL')).body)).toEqual(['TIER_ACT_EXCEEDS']);
    expect(
      refusalCodes((await approve(early, { kind: 'variable', name: 'ZONE_TTL' })).body),
    ).toEqual(['SUPPORT_TIER_APPROVAL_NOTHING_HELD']);
    const word = await said(chat.alice, 'ok, ghi CART_TTL trên production');
    const out = await approve(word, { kind: 'environment', name: 'production' });
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    expect(refusalCodes((await orderTtl('ZONE_TTL')).body)).toEqual(['TIER_ACT_EXCEEDS']);
    const created = await orderTtl('CART_TTL');
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { id, version } = created.body as { id: string; version: number };
    const at = `/api/projects/${w.projectId}/variables/${id}?baseVersion=${version}`;
    const again = await api(agentToken, 'DELETE', at);
    expect(refusalCodes(again.body), JSON.stringify(again.body)).toEqual(['TIER_ACT_EXCEEDS']);
  });

  it('(1204’s judge) an admin outside a machine’s approvers is told so, and no word is recorded', async () => {
    const machine = `rke2-${randomUUID().slice(0, 6).replace(/[0-9]/g, 'x')}`;
    const declared = await api(w.owner, 'POST', `/api/projects/${w.projectId}/servers`, {
      name: machine,
      approverIds: [w.ownerId],
      role: 'api',
      kind: 'k8s',
      mode: 'direct_key',
      environment: 'prod',
    });
    expect(declared.status, JSON.stringify(declared.body)).toBe(201);
    await seedTierPolicy(w.projectId, {
      allows: { production: { configure: 'approval', write: 'approval' } },
    });
    const ordered = await api(agentToken, 'POST', `/api/projects/${w.projectId}/servers/commands`, {
      server: machine,
      action: 'restart',
      params: { target: 'deployment/api' },
    });
    const command = ordered.body.command as { state: string } | undefined;
    expect(command?.state, JSON.stringify(ordered.body)).toBe('waiting_approval');
    const word = await said(chat.alice, `ok, restart ${machine}`);
    const out = await approve(word, { kind: 'server', name: machine }, 'write');
    expect(refusalCodes(out.body), JSON.stringify(out.body)).toEqual([
      'SUPPORT_TIER_APPROVAL_NOT_AN_APPROVER',
    ]);
    const held = await rows(sql`SELECT 1 FROM tier_approvals WHERE message_id = ${word}`);
    expect(held).toHaveLength(0);
  });
});
