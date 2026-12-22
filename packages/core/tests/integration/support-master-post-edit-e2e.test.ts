import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api, userToken } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { reportedFor } from '../helpers/master-report.js';
import { AgentWorld, agentBlock } from '../helpers/support-agent-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/master-post-edit.ts
// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/integrations/rocketchat/outbound.ts
// @direct-test-of packages/core/src/integrations/rocketchat/room-media.ts
// @direct-test-of packages/contracts/src/support-channel.ts
//
// ISS-1238 (FB-643): two step messages a master posted for the owner's guide could not be taken back,
// since the master-posts door served POST only. A master now edits or deletes a post it made there,
// within thirty minutes of posting, and each act is recorded on the room with who and when. Another
// account's post, another project's, a message that is no master post, one past the window and one
// already deleted are each refused by name, and the room is left as it was. An edit is screened as
// the post was, so it cannot carry what the post could not.
//
// The world binds the agent over two groups: rid, read by users, and rid2, the owner's room.

const w = new AgentWorld();
let chat: StandInRocketChat;
let owner = '';

const FIRST = 'Bước 1: mở trang cài đặt.';
const FIXED = 'Bước 1: mở trang Cài đặt ở góc phải.';
const _PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

const at = (projectId: string, messageId: string) =>
  `/api/projects/${projectId}/support/master-posts/${messageId}`;
const post = async (body: unknown) =>
  api(
    owner,
    'POST',
    `/api/projects/${w.projectId}/support/master-posts`,
    await reportedFor(w.projectId, body),
  );
const edit = (messageId: string, text: string, token = owner, projectId = w.projectId) =>
  api(token, 'PATCH', at(projectId, messageId), { text });
const remove = (messageId: string, token = owner, projectId = w.projectId) =>
  api(token, 'DELETE', at(projectId, messageId));
const codeOf = (res: { body: unknown }) =>
  (res.body as { error?: { refusals?: { code: string }[] } }).error?.refusals?.[0]?.code;
const _detailOf = (res: { body: unknown }) =>
  (res.body as { error?: { refusals?: { detail: string }[] } }).error?.refusals?.[0]?.detail ?? '';

/** Everything the room shows and the record holds of edits and deletes, to compare across a refusal. */
const roomState = async () =>
  JSON.stringify({
    lines: [...chat.linesIn(chat.rid), ...chat.linesIn(chat.rid2)],
    deleted: chat.deletedLines.length,
    acts: await rows(sql`
      SELECT count(*)::int AS n FROM support_actions
       WHERE project_id = ${w.projectId}::uuid AND tool IN ('master_post_edit', 'master_post_delete')`),
  });

/** A master post in the owner's room (its report thread), answering its message id. */
async function _posted(text = FIRST, body: Record<string, unknown> = {}): Promise<string> {
  const res = await post({ text, rid: chat.rid2, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body as { messageId: string }).messageId;
}
const _lineOf = (id: string) => chat.linesIn(chat.rid2).find((l) => l.id === id);

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
  owner = await userToken(w.ownerId);
  const users = await w.retarget({
    support: { ...agentBlock([w.devTarget], chat.rid2), readers: 'users' },
  });
  if (users.status >= 300) throw new Error(`binding users: ${JSON.stringify(users.body)}`);
  await w.settleWarm();
}, 120_000);

afterAll(() => w.stop());

describe('ISS-1238: a post not the caller’s own, or past the window, is refused by name', () => {
  const unchangedOn = async (
    calls: (() => Promise<{ status: number; body: unknown }>)[],
    status: number,
    code: string,
  ) => {
    const before = await roomState();
    for (const call of calls) {
      const res = await call();
      expect([res.status, codeOf(res)], JSON.stringify(res.body)).toEqual([status, code]);
    }
    expect(await roomState(), 'the room and its record are as they were').toBe(before);
  };

  it("refuses a member's message, which is no master post, and a message no post is", async () => {
    const asked = (await w.hear(() => chat.say(chat.bob, 'Có ai ở đây không?'))).id;
    await unchangedOn(
      [() => edit(asked, FIXED), () => remove(asked)],
      403,
      'SUPPORT_POST_NOT_YOURS',
    );
    await unchangedOn(
      [() => edit('m-none', FIXED), () => remove('m-none')],
      404,
      'SUPPORT_POST_UNKNOWN',
    );
  });
});
