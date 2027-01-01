import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { supportMaster } from '../helpers/support-master.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/owner-testing-profile-act.ts
// @direct-test-of packages/core/src/support/owner-forge-act.ts
// @direct-test-of packages/core/src/support/master-ruling.ts
// @direct-test-of packages/core/src/support/secret-slots.ts
// ISS-2413 c6 (FB-1912): orvio's owner ordered a shop-owner test account in thread 2LXqedA3ctDszKwHY
// (2027-01-01 06:06Z), and the production testing profile it needed had no door from chat: the master
// was refused SUPPORT_NOT_THE_ROOM_SESSION at the room's act and SUPPORT_SECRET_PROFILE_UNKNOWN at the
// secret link, so the owner was sent to a page. His word now declares and attaches it, production included.

const ORDER = 'tạo tài khoản test chủ shop trên prod giúp anh'; // i18n-allow: the owner's planted order
const SHOP_OWNER = {
  shopOwner: { role: 'project-member', credential: 'secret://test/shop-owner' },
};

const w = new SupportWorld();
let chat: StandInRocketChat;
let slug = '';
let masterToken = '';

const door = (path: string, body: unknown) =>
  api(masterToken, 'POST', `/api/projects/${w.projectId}/support/${path}`, body);

async function said(who: typeof chat.alice, text: string): Promise<string> {
  const id = await chat.say(who, text);
  await expect
    .poll(
      async () =>
        (
          await rows(
            sql`SELECT 1 FROM support_actions WHERE external_id = ${id} AND kind = 'message_in'`,
          )
        ).length,
      { timeout: 15_000 },
    )
    .toBe(1);
  return id;
}

const declare = (message: string, testing: unknown, item = 'prod') =>
  door('master-rulings', {
    rid: chat.rid,
    thread: message,
    message,
    project: slug,
    act: 'testing_profile.declare',
    item,
    testing,
  });

const profile = async (id: string) =>
  (
    await rows<{ document: { actors: Record<string, { credential: string }> } }>(
      sql`SELECT document FROM project_testing_profiles WHERE project_id = ${w.projectId}::uuid AND profile_id = ${id}`,
    )
  )[0]?.document ?? null;

const testingOf = async (environment: string) =>
  (
    await rows<{ testing: string | null }>(
      sql`SELECT document->'environments'->${environment}->>'testing' AS testing FROM project_config_documents WHERE project_id = ${w.projectId}::uuid`,
    )
  )[0]?.testing ?? null;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  // alice, the owner the room's grant names, is a project admin in Forge; bob is a viewer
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
      dev: { tier: 'dev', deploysFrom: 'dev', deployment: { mode: 'external' } },
      prod: { tier: 'production', deploysFrom: 'dev', deployment: { mode: 'external' } },
    },
  });
  ({ token: masterToken } = await supportMaster(w.projectId));
}, 120_000);

afterAll(() => w.stop());

describe("ISS-2413 c6: the owner's word declares a testing profile, production included", () => {
  it('the room act refused to the master names its master-rulings door with the profile', async () => {
    const message = await said(chat.alice, ORDER);
    const out = await door('session/forge-acts', {
      thread: message,
      message,
      project: slug,
      act: 'testing_profile.declare',
      item: 'prod',
      testing: { environment: 'prod', actors: SHOP_OWNER },
    });
    expect(refusalCodes(out.body)).toEqual(['SUPPORT_NOT_THE_ROOM_SESSION']);
    const words = JSON.stringify(out.body);
    expect(words).toContain(`POST /api/projects/${w.projectId}/support/master-rulings`);
    expect(words).toContain('shop-owner');
    expect(await profile('prod')).toBeNull();
  });

  it('the secret link before the profile exists names the owner act that declares it', async () => {
    const message = await said(chat.alice, 'gửi link nhập mật khẩu chủ shop'); // i18n-allow: planted
    const out = await door('master-secret-links', {
      rid: chat.rid,
      thread: message,
      why: 'the shop owner test account',
      kind: 'testing',
      profile: 'prod',
      actor: 'shopOwner',
    });
    expect(refusalCodes(out.body)).toEqual(['SUPPORT_SECRET_PROFILE_UNKNOWN']);
    expect(JSON.stringify(out.body)).toContain('testing_profile.declare');
  });

  it("refuses a message by anyone but the owner, and a shape that misses its profile, writing nothing", async () => {
    const bob = await said(chat.bob, 'anh ấy bảo tạo đi'); // i18n-allow: planted
    const notHis = await declare(bob, { environment: 'prod', actors: SHOP_OWNER });
    expect(refusalCodes(notHis.body)).toEqual(['SUPPORT_FORGE_ACT_NOT_THE_OWNER']);
    const message = await said(chat.alice, ORDER);
    const noTesting = await door('master-rulings', {
      rid: chat.rid,
      thread: message,
      message,
      project: slug,
      act: 'testing_profile.declare',
      item: 'prod',
    });
    expect(refusalCodes(noTesting.body)).toEqual(['SUPPORT_FORGE_ACT_SHAPE']);
    const nowhere = await declare(message, { environment: 'staging', actors: SHOP_OWNER });
    expect(refusalCodes(nowhere.body)).toEqual(['SUPPORT_FORGE_ACT_SHAPE']);
    expect(JSON.stringify(nowhere.body)).toContain('dev, prod');
    expect(await profile('prod')).toBeNull();
    expect(await testingOf('prod')).toBeNull();
  });

  it("declares the production profile and attaches it to prod on the owner's word, as his", async () => {
    const message = await said(chat.alice, ORDER);
    const out = await declare(message, { environment: 'prod', actors: SHOP_OWNER });
    expect(out.status, JSON.stringify(out.body)).toBeLessThan(300);
    expect(JSON.stringify(out.body)).toContain('prod (production) now signs in through it');
    expect((await profile('prod'))?.actors.shopOwner?.credential).toBe('secret://test/shop-owner');
    expect(await testingOf('prod')).toBe('prod');
    const [change] = await rows<{ reason: string }>(
      sql`SELECT reason FROM project_config_changes WHERE project_id = ${w.projectId}::uuid ORDER BY created_at DESC LIMIT 1`,
    );
    expect(change?.reason).toContain(message);
  });

  it('keeps every actor already held when a second one is declared', async () => {
    const message = await said(chat.alice, 'thêm tài khoản nhân viên nữa'); // i18n-allow: planted
    const out = await declare(message, {
      actors: { staff: { role: 'project-member', credential: 'secret://test/staff' } },
    });
    expect(out.status, JSON.stringify(out.body)).toBeLessThan(300);
    expect(Object.keys((await profile('prod'))?.actors ?? {}).sort()).toEqual([
      'shopOwner',
      'staff',
    ]);
  });

  it('the secret link then opens the declared slot', async () => {
    const message = await said(chat.alice, 'gửi link nhập mật khẩu chủ shop'); // i18n-allow: planted
    const out = await door('master-secret-links', {
      rid: chat.rid,
      thread: message,
      why: 'the shop owner test account',
      kind: 'testing',
      profile: 'prod',
      actor: 'shopOwner',
    });
    expect(refusalCodes(out.body)).not.toContain('SUPPORT_SECRET_PROFILE_UNKNOWN');
    expect(refusalCodes(out.body)).not.toContain('SUPPORT_SECRET_SLOT_UNKNOWN');
  });
});
