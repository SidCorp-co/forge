// @direct-test-of packages/core/src/support/check-notice-read.ts
// @direct-test-of packages/core/src/support/master-thread-read.ts
// @direct-test-of packages/core/src/support/master-context.ts

// FB-1527: both reads an owed line prints refused a check notice at /thread.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import { createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const THREAD = 'check:owner-evening-own:0123456789ab';
const OTHERS = 'check:owner-evening-other:ba9876543210';
const NOTE = 'Owner notice: two issues have stood since Monday.';

const seed = (roomId: string, thread: string, project: string) =>
  db.execute(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, output)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'message_in', 'core',
                ${JSON.stringify({ note: NOTE, ownerNotice: { projectId: project } })}::jsonb,
                ${JSON.stringify({ voiced: { projects: [project], basis: 'named' } })}::jsonb)`,
  );

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [home] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [String(home?.slug)] },
  });
  const [r] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
  );
  const other = (await createTestProject(w.ownerId, { name: 'Other Test' })).id;
  await seed(String(r?.id), THREAD, w.projectId);
  await seed(String(r?.id), OTHERS, other);
}, 120_000);

afterAll(async () => {
  await w.stop();
});

const read = async (path: string) => {
  const res = await api(w.owner, 'GET', path);
  return { status: res.status, body: JSON.stringify(res.body) };
};
const context = (thread: string) =>
  read(`/api/projects/${w.projectId}/support/context?rid=${chat.rid}&thread=${thread}`);
const posts = (thread: string) =>
  read(`/api/projects/${w.projectId}/support/master-posts/threads/${thread}?rid=${chat.rid}`);

const images = (thread: string) =>
  read(
    `/api/projects/${w.projectId}/support/master-posts/threads/${thread}/images?rid=${chat.rid}&message=m1`,
  );

describe('the reads an owed line prints take a check notice (FB-1527)', () => {
  it('answers the context read and the thread read with the notice held', async () => {
    for (const res of [await context(THREAD), await posts(THREAD)]) {
      expect(res.status, res.body).toBe(200);
      expect(res.body).toContain(NOTE);
    }
  });

  it('refuses another project’s notice by name, holding its words back', async () => {
    for (const res of [await context(OTHERS), await posts(OTHERS), await images(OTHERS)]) {
      expect(res.status, res.body).not.toBe(200);
      expect(res.body).toContain('a check notice of another project');
      expect(res.body).not.toContain(NOTE);
    }
  });

  it('still refuses a malformed thread id, naming both shapes taken', async () => {
    const res = await posts('check:not a firing');
    expect(res.status).toBe(400);
    expect(res.body).toContain('check:<name>:<firing>');
  });
});
