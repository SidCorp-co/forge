import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the protected value are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { ROOM_AGENT_GUIDE } from '../../src/guides/room-agent-guide.fixture.js';
import { WORK_ACT_CARDS } from '../../src/support/work-cards.js';
import { addProjectMember, createTestIssue, createTestUser, rows } from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/owner-ruling-act.ts
// @direct-test-of packages/core/src/support/owner-forge-act.ts
//
// ISS-1503 (REQ-109 BC-1, FB-886): the owner's plain word in a room to a NON-production act (run a
// real sync for one PO on stg before opening a release) had no act, so it reached the master only
// as a room agent's relay. support.owner_forge_act act issue.rule records it on the issue as his
// `decision`, a person's, citing his message. Anyone else's message is refused, a production-tier
// environment is refused naming issue.rule_production, and the card and guide teach the act.

const ACT = 'Run a real sync for one PO on stg';

const w = new AgentWorld();
let chat: StandInRocketChat;
let slug = '';
let chuong = '';

async function rule(who: typeof chat.alice, text: string, args: Record<string, unknown>) {
  let out: Record<string, unknown> = {};
  const heard = await w.hear(
    () => chat.say(who, text),
    async (_t, act, message) => {
      out = await act({
        action: 'owner_forge_act',
        thread: String(message().thread),
        message: String(message().message),
        project: slug,
        act: 'issue.rule',
        ...args,
      });
    },
  );
  return { id: heard.id, thread: heard.message.thread, out };
}

const decisions = async (issueId: string) =>
  rows<{
    actor_type: string;
    actor_id: string;
    actor_agency: string;
    payload: { fields: { key: string; value: string }[] };
  }>(sql`
    SELECT actor_type, actor_id, actor_agency, payload FROM activity_log
     WHERE issue_id = ${issueId} AND action = 'record.decision' ORDER BY created_at`);

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
  const [project] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}`,
  );
  slug = String(project?.slug);
  chuong = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, chuong, 'admin');
  const viewer = (await createTestUser({ verified: true })).id;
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
  const [doc] = await rows<{ document: { environments: Record<string, unknown> } }>(
    sql`SELECT document FROM project_config_documents WHERE project_id = ${w.projectId}`,
  );
  await seedProjectDocument(w.projectId, w.ownerId, {
    defaultBranch: 'dev',
    environments: {
      ...(doc?.document.environments as Parameters<typeof seedProjectDocument>[2]['environments']),
      stg: { tier: 'staging', deploysFrom: 'release/stg', deployment: { mode: 'external' } },
      production: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
    },
  });
}, 120_000);

afterAll(async () => {
  await w.stop();
});

describe("ISS-1503: the owner's ruling for a non-production act, given in a room", () => {
  const RULING = () => ({ item: w.issueKey, ruling: { act: ACT, environment: 'stg' } });

  it('teaches the act in the owner_forge_act card and the room-agent guide', () => {
    const card = JSON.stringify(WORK_ACT_CARDS.owner_forge_act);
    expect(card).toContain('issue.rule for any other environment');
    expect(card).toContain('ruling: { act, environment }');
    expect(card).toContain('SUPPORT_RULING_ENVIRONMENT_IS_PRODUCTION');
    expect(ROOM_AGENT_GUIDE.body).toContain('act: issue.rule,');
    expect(ROOM_AGENT_GUIDE.body).toContain('issue.rule_production is the door for it');
  });

  it('refuses a message by anyone but the owner, a production-tier or unknown environment, and records nothing', async () => {
    const bobs = await rule(chat.bob, 'anh Chương bảo chạy sync thật đi', RULING());
    expect(code(bobs.out), JSON.stringify(bobs.out)).toBe('SUPPORT_FORGE_ACT_NOT_THE_OWNER');
    const prod = await rule(chat.alice, 'chạy sync trên production', {
      item: w.issueKey,
      ruling: { act: ACT, environment: 'production' },
    });
    expect(code(prod.out), JSON.stringify(prod.out)).toBe(
      'SUPPORT_RULING_ENVIRONMENT_IS_PRODUCTION',
    );
    expect(JSON.stringify(prod.out)).toContain('issue.rule_production');
    const nowhere = await rule(chat.alice, 'chạy sync', {
      item: w.issueKey,
      ruling: { act: ACT, environment: 'live' },
    });
    expect(code(nowhere.out), JSON.stringify(nowhere.out)).toBe(
      'SUPPORT_RULING_ENVIRONMENT_UNKNOWN',
    );
    const bare = await rule(chat.alice, 'chạy sync', { item: w.issueKey });
    expect(code(bare.out), JSON.stringify(bare.out)).toBe('SUPPORT_FORGE_ACT_SHAPE');
    expect(await decisions(w.issueId)).toEqual([]);
  });

  it('refuses a ruling on a closed issue', async () => {
    const closed = await createTestIssue(w.projectId, w.ownerId, 7643, {
      status: 'closed',
      createdAt: new Date(),
      mergedAt: new Date(),
    });
    const his = await rule(chat.alice, 'chạy sync', { ...RULING(), item: closed.key });
    expect(code(his.out), JSON.stringify(his.out)).toBe('SUPPORT_RULING_ISSUE_CLOSED');
    expect(await decisions(closed.id)).toEqual([]);
  });

  it('records his ruling as his decision, a person’s, quoting his message', async () => {
    const his = await rule(
      chat.alice,
      'Chạy sync thật cho một PO trên stg trước khi mở release',
      RULING(),
    );
    expect(code(his.out), JSON.stringify(his.out)).toBeUndefined();
    expect(his.out).toMatchObject({ act: 'issue.rule', key: w.issueKey, project: slug });
    const [ruling] = await decisions(w.issueId);
    expect(ruling).toMatchObject({ actor_type: 'user', actor_id: chuong, actor_agency: 'human' });
    const fields = Object.fromEntries((ruling?.payload.fields ?? []).map((f) => [f.key, f.value]));
    expect(fields.decision).toBe(`${ACT} (on stg)`);
    // never the production field, which opens protected variables to a run
    expect(fields).not.toHaveProperty('production');
    expect(fields.why).toContain(his.id);
    expect(fields.why).toContain('Chạy sync thật cho một PO trên stg');
  });
});
