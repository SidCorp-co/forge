import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { settleOwnerWait } from '../../src/support/owner-settle.js';
import { insertAction, type RoomRow, roomsOfProject } from '../../src/support/store.js';
import { postTechnical } from '../../src/support/technical-channel.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, rows } from '../helpers/factories.js';
import { AgentWorld, OWNER_ID } from '../helpers/support-agent-world.js';

// @direct-test-of packages/core/src/support/owner-settle.ts
// @direct-test-of packages/core/src/support/master-tell.ts
// ISS-1717 c6: an owner ask recorded before ask_owner retired (ISS-2027) still settles by its id.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const BABO = {
  name: 'babo',
  persona: 'You are Babo. You coordinate Forge and delivery for the team.',
  grants: ['read'],
};
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const w = new AgentWorld();
let ops = '';
let siblingId = '';
let tech = '';
let agent: RoomRow;
let shared: RoomRow;

const link = () =>
  db.execute(sql`
    INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
    SELECT 'rocketchat', ${namespaceFromServerUrl(w.stand.serverUrl)}, ${OWNER_ID}, ${w.ownerId}, 'channel_email_match'
     WHERE NOT EXISTS (SELECT 1 FROM assistant_speaker_links WHERE external_id = ${OWNER_ID})`);

beforeAll(async () => {
  await w.openAgent();
  ops = w.stand.rid3;
  const [home] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const sibling = await createTestProject(w.ownerId, { orgId: String(home?.org_id) });
  await addProjectMember(sibling.id, w.ownerId, 'owner');
  siblingId = sibling.id;
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: { serverUrl: w.stand.serverUrl, role: BABO },
    secrets: { authToken: w.stand.bot.authToken, userId: w.stand.bot.userId },
    bindings: [
      {
        projectId: sibling.id,
        role: 'service',
        target: { provider: 'rocketchat', rids: [ops], operations: { scope: 'forge' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  await settleOutbox();
  await w.settleWarm();
  await db.execute(
    sql`UPDATE project_config_documents SET document = document - 'technicalChannel', revision = revision + 1 WHERE project_id = ${w.projectId}`,
  );
  const mine = (await roomsOfProject(w.projectId)).find((r) => r.rid === w.stand.rid);
  const theirs = (await roomsOfProject(siblingId)).find((r) => r.rid === ops);
  if (!mine || !theirs) throw new Error('the agent room or the shared operations room is missing');
  agent = mine;
  shared = theirs;
  // the project's own thread of the shared room, opened by its first need
  const opened = await postTechnical(agent, 'Kênh kỹ thuật của dự án', '/need');
  if (!opened.ok || !opened.value.thread) throw new Error(JSON.stringify(opened));
  tech = opened.value.thread;
  await link();
}, 120_000);

afterAll(() => w.stop());

/** A message the chat server signed for `by`, recorded on the shared room's row as inbound records it. */
async function plant(id: string, by: { key: string; label: string }, text: string, thread = tech) {
  w.stand.uploads.set(id, { bytes: PNG, mime: 'image/png' });
  await insertAction({
    roomId: shared.id,
    projectId: shared.projectId,
    conversationId: null,
    kind: 'message_in',
    actorKind: 'member',
    actorKey: by.key,
    actorLabel: by.label,
    thread,
    externalId: id,
    input: {
      text,
      images: [
        {
          name: 'clip.png',
          mime: 'image/png',
          ref: `${w.stand.serverUrl}/file-upload/${id}/clip.png`,
        },
      ],
    },
  });
}
const OWNER = { key: OWNER_ID, label: 'alice' };

describe('ISS-1717 c6 (ISS-1644, ISS-1686): an owner ask settles by its id, and a master tells a result by it', () => {
  async function askOnBobsThread(text: string): Promise<{ ask: string; thread: string }> {
    const heard = await w.hear(() => w.stand.say(w.stand.bob, text));
    const thread = String(heard.message.thread);
    const row = await insertAction({
      roomId: agent.id,
      projectId: agent.projectId,
      conversationId: null,
      kind: 'routed',
      actorKind: 'session',
      tool: 'ask_owner',
      thread,
      input: { question: `${text}?`, record: null, issueId: null },
      output: {
        owner: OWNER_ID,
        mentioned: true,
        channel: 'thread',
        rid: ops,
        thread: tech,
        messageId: null,
      },
    });
    if (!row) throw new Error('the ask was not recorded');
    return { ask: row.id, thread };
  }

  function turnsSeen(): { thread: string; notes: string }[] {
    const seen: { thread: string; notes: string }[] = [];
    w.box.model = async (turn) => {
      seen.push({
        thread: turn.messages[0]?.thread ?? '',
        notes: turn.messages.map((m) => m.text).join('\n'),
      });
    };
    return seen;
  }

  it("settles his ask by its id citing his message, and his answer starts a turn in the asker's thread", async () => {
    const { ask, thread } = await askOnBobsThread('Có cần chặn đơn hàng lỗi không');
    await plant('M-ask-1', OWNER, 'Chặn lại, mai mở');
    await w.settleWarm();
    const seen = turnsSeen();
    const out = await settleOwnerWait(shared, { thread: tech, ask, message: 'M-ask-1' });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(out.ok && out.value.answeredIn).toBe(thread);
    await expect
      .poll(() => seen.find((t) => t.thread === thread)?.notes ?? '', { timeout: 15_000 })
      .toContain('Chặn lại, mai mở');
    const again = await settleOwnerWait(shared, { thread: tech, ask, message: 'M-ask-1' });
    expect(JSON.stringify(again)).toContain('SUPPORT_ASK_ALREADY_ANSWERED');
    // ISS-2092 c2: a tell on the answered ask is refused, naming the answer and where it was given
    const told = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-tells`, {
      ask,
      facts: 'Should the failing orders still be blocked?',
    });
    expect(told.status).toBe(409);
    expect(JSON.stringify(told.body)).toContain('SUPPORT_ASK_ALREADY_ANSWERED');
    expect(JSON.stringify(told.body)).toContain('M-ask-1');
    expect(JSON.stringify(told.body)).toContain(tech);
  });

  it('refuses an unknown ask id by name, records nothing and tells nobody', async () => {
    await plant('M-ask-2', OWNER, 'ok');
    const before = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE external_id = 'M-ask-2' AND room_id = ${agent.id}::uuid`,
    );
    const unknown = randomUUID();
    const out = await settleOwnerWait(shared, { thread: tech, ask: unknown, message: 'M-ask-2' });
    expect(out.ok).toBe(false);
    expect(JSON.stringify(out)).toContain('SUPPORT_ASK_UNKNOWN');
    const told = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-tells`, {
      ask: unknown,
      facts: 'The order block is lifted.',
    });
    expect(told.status).not.toBe(200);
    expect(JSON.stringify(told.body)).toContain('SUPPORT_ASK_UNKNOWN');
    const after = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE external_id = 'M-ask-2' AND room_id = ${agent.id}::uuid`,
    );
    expect(after[0]?.n).toBe(before[0]?.n);
  });

  it("refuses another project's ask id on the master's tell by name", async () => {
    const { ask } = await askOnBobsThread('Có cần đổi giá ship không');
    const told = await api(w.owner, 'POST', `/api/projects/${siblingId}/support/master-tells`, {
      ask,
      facts: 'Shipping prices stay.',
    });
    expect(told.status).not.toBe(200);
    expect(JSON.stringify(told.body)).toContain('SUPPORT_ASK_OTHER_PROJECT');
  });

  it("starts a turn in the asker's thread when the master tells a result by the ask id alone", async () => {
    const { ask, thread } = await askOnBobsThread('Khi nào xuất được báo cáo tồn kho');
    await w.settleWarm();
    const seen = turnsSeen();
    const wait = process.env.SUPPORT_TELL_WAIT_MS;
    process.env.SUPPORT_TELL_WAIT_MS = '300';
    try {
      const told = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-tells`, {
        ask,
        facts: 'The stock report exports again since 10:00.',
      });
      expect(told.status, JSON.stringify(told.body)).toBe(200);
      await expect
        .poll(() => seen.find((t) => t.thread === thread)?.notes ?? '', { timeout: 15_000 })
        .toContain('stock report exports again');
    } finally {
      process.env.SUPPORT_TELL_WAIT_MS = wait ?? '';
    }
  });
});
