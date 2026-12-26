import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { widenConversationScope } from '../../src/conversations/index.js';
import { mintPat } from '../../src/credentials/pat.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { db } from '../../src/db/client.js';
import { postAsMaster } from '../../src/support/master-post.js';
import { readThreadAsMaster } from '../../src/support/master-thread-read.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, bindTestRunner, createTestProject, rows } from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// ISS-2227 c1: the access follows the placement after a second placement, and through the tree doors.
// @direct-test-of packages/core/src/support/shared-thread.ts

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let epod = '';
let mail = '';
let epodRoom = '';
let binding = '';
const now = Date.now();
let seq = 0;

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

async function message(o: { thread: string; text: string; voiced: string[]; min: number }) {
  seq += 1;
  const [row] = await rows<{ id: string }>(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
    VALUES (${epodRoom}::uuid, ${epod}::uuid, ${o.thread}, 'message_in', 'member', 'u-owner', 'owner',
            ${JSON.stringify({ text: o.text })}::jsonb,
            ${JSON.stringify({ voiced: { projects: o.voiced, basis: 'placed' }, receiver: { state: 'placed', attempt: 1 } })}::jsonb,
            ${`reach-${seq}`}, ${new Date(now - o.min * 60_000).toISOString()}::timestamptz, ${new Date(now - o.min * 60_000).toISOString()}::timestamptz)
    RETURNING id`);
  const id = String(row?.id);
  await placeMessage(id, o.voiced, { kind: 'wait', state: 'open' });
  return id;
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

describe('ISS-2227 c1: a second placement opens the thread to the project it names', () => {
  it('mail, placed on a message of EPOD’s thread after EPOD was, reads and posts there; before it, it is refused', async () => {
    const THREAD_EPOD2 = 'EPODthread0000002';
    await record({
      [await slugOf(epod)]: THREAD_EPOD2,
      [await slugOf(mail)]: 'MAILthread0000001',
    });
    const id = await message({
      thread: THREAD_EPOD2,
      text: 'SECOND-PLACEMENT việc này là của bên mail',
      voiced: [epod],
      min: 9,
    });
    const before = await readThreadAsMaster(
      { userId: w.ownerId, projectId: mail },
      { thread: THREAD_EPOD2 },
    );
    expect(JSON.stringify(before)).toContain('SUPPORT_THREAD_UNKNOWN');
    // the receiver places it again, on mail: a point of mail's, revision 2 of the same message
    await db.execute(sql`
      WITH m AS (SELECT cm.id, cm.conversation_id FROM conversation_messages cm JOIN support_actions a
                   ON a.conversation_id = cm.conversation_id AND a.external_id = cm.external_id WHERE a.id = ${id}::uuid),
           n AS (INSERT INTO conversation_nodes (conversation_id, kind, state, statement, visibility, born_message_id, project_id)
                 SELECT conversation_id, 'wait', 'open', 'mail owes this', 'group', id, ${mail}::uuid FROM m RETURNING id, conversation_id, born_message_id)
      INSERT INTO conversation_placements (conversation_id, message_id, revision, ord, act, node_id, fingerprint)
      SELECT conversation_id, born_message_id, 2, 0, 'open', id, 'y' FROM n`);
    expect(
      (await roomMessagesOwed(mail)).find((m) => m.id === id),
      'owed to mail',
    ).toBeTruthy();
    // red before: SUPPORT_THREAD_UNKNOWN, the read followed the projects first voiced alone
    const read = await readThreadAsMaster(
      { userId: w.ownerId, projectId: mail },
      { thread: THREAD_EPOD2 },
    );
    expect(read.ok, JSON.stringify(read)).toBe(true);
    if (read.ok)
      expect(read.value.posts.some((p) => p.text.includes('SECOND-PLACEMENT'))).toBe(true);
    const post = await postAsMaster({ userId: w.ownerId, projectId: mail }, {
      thread: THREAD_EPOD2,
      text: 'Bên mail đã nhận việc này.',
      report: 'placed-answer',
    } as never);
    expect(JSON.stringify(post)).not.toContain('SUPPORT_THREAD_UNKNOWN');
  });
});

// @direct-test-of packages/core/src/conversations/tree-placed.ts
// @direct-test-of packages/core/src/conversations/tree-routes.ts
describe('ISS-2227 c1: the tree doors answer the placed project by its own credential, for its message alone', () => {
  it('reads the message, its branch and the decision citing it, and places it on; the rest of the room stays refused', async () => {
    const id = await message({
      thread: 'TREEthread0000001',
      text: 'TREE-DOORS sửa giúp bên mail',
      voiced: [mail],
      min: 8,
    });
    const other = await message({
      thread: 'TREEthread0000001',
      text: 'TREE-DOORS-OTHER của riêng EPOD',
      voiced: [epod],
      min: 7,
    });
    const [{ conversation_id: conv = '' } = { conversation_id: '' }] = await rows<{
      conversation_id: string;
    }>(sql`SELECT conversation_id FROM support_actions WHERE id = ${id}::uuid`);
    // one conversation for both, about both projects, as the receiver widens a thread's
    await db.execute(
      sql`UPDATE support_actions SET conversation_id = ${conv}::uuid WHERE id = ${other}::uuid`,
    );
    await db.execute(sql`
      UPDATE conversation_nodes SET conversation_id = ${conv}::uuid
       WHERE id IN (SELECT cp.node_id FROM conversation_placements cp JOIN conversation_messages cm ON cm.id = cp.message_id
                     WHERE cm.external_id = (SELECT external_id FROM support_actions WHERE id = ${other}::uuid))`);
    await db.execute(sql`
      UPDATE conversation_placements SET conversation_id = ${conv}::uuid
       WHERE message_id IN (SELECT id FROM conversation_messages WHERE external_id = (SELECT external_id FROM support_actions WHERE id = ${other}::uuid))`);
    await db.execute(sql`
      UPDATE conversation_messages SET conversation_id = ${conv}::uuid, seq = seq + 1000
       WHERE external_id = (SELECT external_id FROM support_actions WHERE id = ${other}::uuid)`);
    await widenConversationScope(conv, [epod, mail]);
    const msgOf = async (action: string) =>
      (
        await rows<{ id: string; external_id: string }>(sql`
          SELECT cm.id, cm.external_id FROM conversation_messages cm JOIN support_actions a ON a.external_id = cm.external_id
           WHERE a.id = ${action}::uuid AND cm.conversation_id = ${conv}::uuid`)
      )[0] ?? { id: '', external_id: '' };
    const placedMsg = await msgOf(id);
    const otherMsg = await msgOf(other);
    // the receiver's decision, made on the thread's project, citing the message it placed on mail
    await db.execute(sql`
      INSERT INTO conversation_decisions (conversation_id, project_id, scope_key, subject, subject_key, statement, decided_by_key, evidence, basis, visibility)
      VALUES (${conv}::uuid, ${epod}::uuid, 'project', 'who owes the mail fix', 'who-owes-mail', 'mail owes the fix (assumed)',
              'receiver', ARRAY[${placedMsg.id}::uuid], 'assumption', 'group')`);
    const mailToken = (
      await mintPat({
        permissions: ['*'],
        userId: w.ownerId,
        name: 'mail-only',
        projectIds: [mail],
        grantEpoch: PAT_GRANT_EPOCH,
      })
    ).plaintext;
    const base = `/api/conversations/${conv}/tree`;

    // red before: each answered 404 project not found, the room's every project being checked
    const got = await api(mailToken, 'GET', `${base}/message?externalId=${placedMsg.external_id}`);
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect((got.body.messages as { id: string }[]).map((m) => m.id)).toEqual([placedMsg.id]);
    const branch = await api(mailToken, 'GET', `${base}/branch?message=${placedMsg.id}`);
    expect(branch.status, JSON.stringify(branch.body)).toBe(200);
    expect(branch.body.decisions).toEqual([
      expect.objectContaining({ statement: 'mail owes the fix (assumed)' }),
    ]);
    const decisions = await api(mailToken, 'GET', `${base}/decisions`);
    expect(decisions.status, JSON.stringify(decisions.body)).toBe(200);
    expect(decisions.body.decisions).toEqual([
      expect.objectContaining({ statement: 'mail owes the fix (assumed)' }),
    ]);
    const place = await api(mailToken, 'POST', `${base}/place`, {
      message: placedMsg.id,
      revision: 2,
      acts: [
        { act: 'open', kind: 'wait', statement: 'Mail hands the fix back to EPOD', project: epod },
      ],
    });
    expect(place.status, JSON.stringify(place.body)).toBe(201);

    // bounded: another message of the room, its points, and a point of another project stay refused
    const outside = await api(
      mailToken,
      'GET',
      `${base}/message?externalId=${otherMsg.external_id}`,
    );
    expect(outside.status).toBe(403);
    expect(JSON.stringify(outside.body)).toContain('reaches only the messages placed on project');
    expect((await api(mailToken, 'GET', `${base}/branch?message=${otherMsg.id}`)).status).toBe(403);
    expect((await api(mailToken, 'GET', `${base}/nodes`)).status).toBe(404);
    const [epodNode] = await rows<{ id: string }>(
      sql`SELECT id FROM conversation_nodes WHERE conversation_id = ${conv}::uuid AND project_id = ${epod}::uuid ORDER BY created_at LIMIT 1`,
    );
    const touch = await api(mailToken, 'POST', `${base}/place`, {
      message: placedMsg.id,
      revision: 3,
      acts: [{ act: 'close', node: String(epodNode?.id), state: 'dropped' }],
    });
    expect(touch.status, JSON.stringify(touch.body)).toBe(403);
    const unplacedMine = await api(mailToken, 'POST', `${base}/place`, {
      message: otherMsg.id,
      revision: 1,
      acts: [
        { act: 'open', kind: 'wait', statement: 'Mail takes the EPOD one too', project: mail },
      ],
    });
    expect(unplacedMine.status).toBe(403);
  });
});
