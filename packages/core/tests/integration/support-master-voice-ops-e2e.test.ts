import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/master-voice-post.ts
//
// ISS-1885 F10: a master answers in its own thread of a voiced operations room (Forge-Communicate) with
// no report named, and its words are not screened: the voiced branch comes before the report branch.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let thread = '';
const WORDS = 'Đã land ISS-4242 ở commit 3f9c2ab81d7e, anh xem giúp em.';

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({
    rids: [chat.rid],
    operations: { scope: 'forge' },
    masterVoice: { projects: [slug] },
  });
  thread = chat.wroteWhileAway(
    chat.rid,
    chat.alice,
    'Forge-Communicate: this project',
    new Date(),
    {
      bot: true,
    },
  );
  const [b] = await rows<{ id: string }>(
    sql`SELECT id FROM integration_bindings WHERE connection_id = ${w.rcConnectionId}::uuid`,
  );
  const path = `/api/projects/${w.projectId}/bindings/${String(b?.id)}`;
  const got = await api(w.owner, 'GET', path);
  const document = got.body.document as { target: Record<string, unknown> };
  const put = await api(w.owner, 'PUT', path, {
    baseRevision: got.body.revision,
    document: {
      ...document,
      target: {
        ...document.target,
        operations: { scope: 'forge', threads: { [chat.rid]: { [slug]: thread } } },
      },
    },
  });
  expect(put.status, JSON.stringify(put.body)).toBe(200);
  await settleOutbox();
}, 120_000);

afterAll(() => w.stop());

describe('a master in its own thread of a voiced operations room', () => {
  it('answers with no report named, as written', async () => {
    const res = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, {
      thread,
      rid: chat.rid,
      text: WORDS,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(chat.linesIn(chat.rid).find((l) => l.tmid === thread)?.text).toBe(WORDS);
  });
});
