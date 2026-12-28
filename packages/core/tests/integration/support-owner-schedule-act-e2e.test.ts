import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/owner-schedule-act.ts
// @direct-test-of packages/core/src/support/owner-forge-act.ts
//
// ISS-2288 c131 (FB-1642, GetContent 2026-12-27): the master prepared a prompt schedule at 07:30 and a
// daily review at 08:00 and held them for the owner's OK; his OK in chat had no act to make them
// (SUPPORT_FORGE_ACT_NO_CONSENT_PATH), and POST /api/schedules refused the master PERMISSION_FORBIDDEN.

const w = new AgentWorld();
let chat: StandInRocketChat;
let slug = '';
let chuong = '';
let viewer = '';

async function askBy(who: typeof chat.alice, text: string, args: Record<string, unknown>) {
  let out: Record<string, unknown> = {};
  let said = '';
  const heard = await w.hear(
    () => chat.say(who, text),
    async (_t, act, message) => {
      said = String(message().message);
      out = await act({
        action: 'owner_forge_act',
        thread: String(message().thread),
        message: said,
        project: slug,
        ...args,
      });
    },
  );
  return { id: heard.id, message: said, out };
}

const schedulesNamed = (name: string) =>
  rows<{
    id: string;
    kind: string;
    cron: string;
    enabled: boolean;
    owner_id: string;
    time_zone: string | null;
  }>(
    sql`SELECT id, kind, cron, enabled, owner_id, time_zone FROM schedules WHERE project_id = ${w.projectId}::uuid AND name = ${name}`,
  );

const SECURITY = {
  act: 'schedule.create',
  item: 'Security watch',
  schedule: {
    kind: 'prompt',
    cron: '30 7 * * *',
    timeZone: 'Asia/Ho_Chi_Minh',
    prompt: 'Read the overnight security findings and post what needs the owner.',
  },
};
const REVIEW = {
  act: 'schedule.create',
  item: 'Daily review',
  schedule: { kind: 'daily_review', cron: '0 8 * * *', timeZone: 'Asia/Ho_Chi_Minh' },
};

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
  const [project] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}`,
  );
  slug = String(project?.slug);
  chuong = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, chuong, 'admin');
  viewer = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, viewer, 'viewer');
  const namespace = new URL(chat.serverUrl).host;
  for (const [member, userId] of [
    [chat.alice, chuong],
    [chat.bob, viewer],
  ] as const) {
    await db.execute(sql`
      INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
      VALUES ('rocketchat', ${namespace}, ${member.userId}, ${member.username}, ${userId}, 'channel_email_match')`);
  }
}, 120_000);

afterAll(async () => {
  await w.stop();
});

describe("ISS-2288 c131: the owner's plain yes in a room puts a schedule in force", () => {
  it("refuses someone else's message, and an owner without project.admin, writing nothing", async () => {
    const bobs = await askBy(chat.bob, 'anh Chương OK lịch theo dõi bảo mật rồi', SECURITY);
    expect(code(bobs.out), JSON.stringify(bobs.out)).toBe('SUPPORT_FORGE_ACT_NOT_THE_OWNER');
    await db.execute(sql`
      UPDATE project_members SET role = 'member' WHERE project_id = ${w.projectId} AND user_id = ${chuong}`);
    try {
      const member = await askBy(chat.alice, 'OK tạo lịch đi em', SECURITY);
      expect(code(member.out), JSON.stringify(member.out)).toBe('PERMISSION_FORBIDDEN');
      expect(JSON.stringify(member.out)).toContain('Nothing was written');
    } finally {
      await db.execute(sql`
        UPDATE project_members SET role = 'admin' WHERE project_id = ${w.projectId} AND user_id = ${chuong}`);
    }
    expect(await schedulesNamed('Security watch')).toEqual([]);
  });

  it('creates the prompt schedule and the daily review as him, naming each, its times and his account', async () => {
    const security = await askBy(chat.alice, 'OK em, tạo cả hai lịch nhé', SECURITY);
    expect(code(security.out), JSON.stringify(security.out)).toBeUndefined();
    const told = String(security.out.recorded);
    expect(told).toContain('"Security watch" (prompt)');
    expect(told).toContain('30 7 * * * in Asia/Ho_Chi_Minh');
    expect(told).toContain(`runs under ${chat.alice.username}'s account`);
    expect(security.out.schedule).toMatchObject({
      kind: 'prompt',
      enabled: true,
      runsAs: chat.alice.username,
    });
    const [row] = await schedulesNamed('Security watch');
    expect(row).toMatchObject({
      kind: 'prompt',
      cron: '30 7 * * *',
      owner_id: chuong,
      time_zone: 'Asia/Ho_Chi_Minh',
    });

    const review = await askBy(chat.alice, 'OK review hằng ngày 8h', REVIEW);
    expect(code(review.out), JSON.stringify(review.out)).toBeUndefined();
    expect(String(review.out.recorded)).toContain('"Daily review" (daily_review)');
    expect(await schedulesNamed('Daily review')).toHaveLength(1);
  });

  it('turns one off and removes the other as he asks; a name no schedule holds is refused by name', async () => {
    const off = await askBy(chat.alice, 'tắt lịch bảo mật đi', {
      act: 'schedule.change',
      item: 'Security watch',
      schedule: { enabled: false },
    });
    expect(code(off.out), JSON.stringify(off.out)).toBeUndefined();
    expect(String(off.out.recorded), JSON.stringify(off.out)).toContain('off');
    expect((await schedulesNamed('Security watch'))[0]?.enabled).toBe(false);
    const [review] = await schedulesNamed('Daily review');
    const gone = await askBy(chat.alice, 'bỏ review hằng ngày', {
      act: 'schedule.change',
      item: String(review?.id),
      schedule: { remove: true },
    });
    expect(code(gone.out), JSON.stringify(gone.out)).toBeUndefined();
    expect(await schedulesNamed('Daily review')).toEqual([]);
    const unknown = await askBy(chat.alice, 'tắt lịch backup', {
      act: 'schedule.change',
      item: 'Nightly backup',
      schedule: { enabled: false },
    });
    expect(code(unknown.out), JSON.stringify(unknown.out)).toBe('SUPPORT_SCHEDULE_UNKNOWN');
    expect(JSON.stringify(unknown.out)).toContain('Security watch');
  });
});
