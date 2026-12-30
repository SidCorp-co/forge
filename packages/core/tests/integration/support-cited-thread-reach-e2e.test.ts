// ISS-2288 c48 (ISS-2251): a master reads another project's thread that its own open promise or hold cites.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { readThreadAsMaster } from '../../src/support/master-thread-read.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestIssue,
  createTestProject,
  rows,
} from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/shared-thread.ts

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let epod = '';
let mail = '';
let epodRoom = '';
let binding = '';
const now = Date.now();

const slugOf = async (id: string) =>
  String(
    (await rows<{ slug: string }>(sql`SELECT slug FROM projects WHERE id = ${id}::uuid`))[0]?.slug,
  );

async function record(threads: Record<string, string>) {
  const path = `/api/projects/${epod}/bindings/${binding}`;
  const got = await api(w.owner, 'GET', path);
  expect(got.status, JSON.stringify(got.body)).toBe(200);
  const document = got.body.document as { target: { operations?: Record<string, unknown> } };
  const put = await api(w.owner, 'PUT', path, {
    baseRevision: got.body.revision,
    document: {
      ...document,
      target: {
        ...document.target,
        operations: {
          ...document.target.operations,
          scope: 'forge',
          threads: { [chat.rid3]: threads },
        },
      },
    },
  });
  expect(put.status, JSON.stringify(put.body)).toBe(200);
}

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  epod = w.projectId;
  const [org] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${epod}::uuid`,
  );
  mail = (await createTestProject(w.ownerId, { orgId: String(org?.org_id), name: 'Sidcorp Mail' }))
    .id;
  await addProjectMember(mail, w.ownerId, 'owner');
  await bindTestRunner(mail, w.box.deviceId);
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: {
      serverUrl: chat.serverUrl,
      role: {
        name: 'babo',
        persona: 'You are Babo. You coordinate Forge for the team.',
        grants: ['read'],
      },
    },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId: epod,
        role: 'service',
        target: { provider: 'rocketchat', rids: [chat.rid3], operations: { scope: 'forge' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  await settleOutbox();
  const connection = String((rc.body.connection as { id: string }).id);
  const [b] = await rows<{ id: string }>(
    sql`SELECT id FROM integration_bindings WHERE connection_id = ${connection}::uuid`,
  );
  binding = String(b?.id);
  [{ id: epodRoom } = { id: '' }] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid3} AND project_id = ${epod}::uuid`,
  );
}, 240_000);

afterAll(() => w.stop());

async function unplaced(thread: string, external: string, text: string) {
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, external_id, created_at)
    VALUES (${epodRoom}::uuid, ${epod}::uuid, ${thread}, 'message_in', 'member', 'u-owner', 'owner',
            ${JSON.stringify({ text })}::jsonb, ${external}, now() - interval '5 minutes')`);
}

describe('ISS-2288 c48 (ISS-2251): a master reads a thread its own open promise or hold cites', () => {
  it('reads another project’s thread once a promise or a hold of its own cites it; a thread neither cites stays refused naming both', async () => {
    const PROMISED = 'PROMthread0000001';
    const HELD = 'HOLDthread0000001';
    const NEITHER = 'NONEthread0000001';
    await record({
      [await slugOf(epod)]: PROMISED,
      [`${await slugOf(epod)}-2`]: HELD,
      [`${await slugOf(epod)}-3`]: NEITHER,
      [await slugOf(mail)]: 'MAILthread0000001',
    });
    await unplaced(PROMISED, 'PROMmsg0000000001', 'PROMISED-TEXT mail hứa trả lời');
    await unplaced(HELD, 'HOLDmsg0000000001', 'HELD-TEXT chờ chị Lan trả lời');
    await unplaced(NEITHER, 'NONEmsg0000000001', 'NEITHER-TEXT của riêng EPOD');
    const read = (thread: string) =>
      readThreadAsMaster({ userId: w.ownerId, projectId: mail }, { thread, rid: chat.rid3 });

    for (const thread of [PROMISED, HELD, NEITHER]) {
      const before = await read(thread);
      expect(before.ok, thread).toBe(false);
      expect(JSON.stringify(before)).toContain('SUPPORT_THREAD_UNKNOWN');
      expect(JSON.stringify(before)).toContain(
        'a thread an open promise of this project or a hold on one of its open issues cites by a message id',
      );
    }

    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input)
      VALUES (${epodRoom}::uuid, ${epod}::uuid, ${PROMISED}, 'routed', 'session', 'master_promise',
              ${JSON.stringify({ what: 'trả lời', by: 'master', voice: 'master', dueAt: new Date(now + 3_600_000).toISOString(), for: mail })}::jsonb)`);
    const { id: issue } = await createTestIssue(mail, w.ownerId, 9101, {
      status: 'on_hold',
      createdAt: new Date(now - 3_600_000),
    });
    const fields = [
      { key: 'decision', value: 'hold until Lan answers' },
      { key: 'why', value: 'asked in chat by message HOLDmsg0000000001; no answer yet' },
    ];
    const held = await api(w.owner, 'POST', `/api/issues/${issue}/events`, {
      kind: 'decision',
      contract: 1,
      fields,
    });
    expect(held.status, JSON.stringify(held.body)).toBe(201);

    for (const [thread, text] of [
      [PROMISED, 'PROMISED-TEXT'],
      [HELD, 'HELD-TEXT'],
    ] as const) {
      const after = await read(thread);
      expect(after.ok, JSON.stringify(after)).toBe(true);
      if (after.ok) expect(after.value.posts.some((p) => p.text.includes(text))).toBe(true);
    }
    expect(JSON.stringify(await read(NEITHER))).toContain('SUPPORT_THREAD_UNKNOWN');
  });
});
