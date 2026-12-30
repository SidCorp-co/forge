// ISS-2227 c1: the placed project reads and posts in the thread of a message placed on it.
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
import {
  addProjectMember,
  bindTestRunner,
  createTestIssue,
  createTestProject,
  rows,
} from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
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
    await db.execute(sql`
      INSERT INTO conversation_decisions (conversation_id, project_id, scope_key, subject, subject_key, statement, decided_by_key, evidence, basis, visibility, source_message_id, said_at)
      VALUES (${conv}::uuid, ${epod}::uuid, 'project', 'who owes the mail fix', 'who-owes-mail', 'mail owes the fix (assumed)',
              'receiver', ARRAY[${placedMsg.id}::uuid], 'assumption', 'group', ${placedMsg.id}::uuid, now())`);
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

    const outside = await api(
      mailToken,
      'GET',
      `${base}/message?externalId=${otherMsg.external_id}`,
    );
    expect(outside.status).toBe(403);
    expect(JSON.stringify(outside.body)).toContain('reaches only the messages placed on project');
    expect((await api(mailToken, 'GET', `${base}/branch?message=${otherMsg.id}`)).status).toBe(403);
    const points = await api(mailToken, 'GET', `${base}/nodes`);
    expect(points.status, JSON.stringify(points.body)).toBe(200);
    expect((points.body.nodes as { project: string | null }[]).map((n) => n.project)).not.toContain(
      epod,
    );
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

async function roomThread(room: string, thread: string, scope: string[]) {
  const [c] = await rows<{ id: string }>(
    sql`INSERT INTO conversations (adapter, external_id, shape) VALUES ('rocketchat', ${`srv ${room} ${thread}`}, 'group') RETURNING id`,
  );
  const conv = String(c?.id);
  await widenConversationScope(conv, scope);
  return conv;
}

async function said(conv: string, text: string) {
  const [m] = await rows<{ id: string }>(
    sql`INSERT INTO conversation_messages (conversation_id, seq, role, content, external_id, author_key)
        VALUES (${conv}::uuid, (SELECT COALESCE(MAX(seq), 0) + 1 FROM conversation_messages WHERE conversation_id = ${conv}::uuid), 'user', ${text}, ${`ext-${conv}-${text}`}, 'u-x') RETURNING id`,
  );
  return String(m?.id);
}

async function pointOn(conv: string, born: string, project: string, statement: string) {
  const [n] = await rows<{ id: string }>(
    sql`INSERT INTO conversation_nodes (conversation_id, kind, state, statement, visibility, born_message_id, project_id)
        VALUES (${conv}::uuid, 'wait', 'open', ${statement}, 'group', ${born}::uuid, ${project}::uuid) RETURNING id`,
  );
  return String(n?.id);
}

async function placeOn(conv: string, message: string, node: string) {
  await db.execute(
    sql`INSERT INTO conversation_placements (conversation_id, message_id, revision, ord, act, node_id, fingerprint)
        VALUES (${conv}::uuid, ${message}::uuid, 1, 0, 'attach', ${node}::uuid, ${`f-${message}`})`,
  );
}

const tokenOf = async (project: string, name: string) =>
  (
    await mintPat({
      permissions: ['*'],
      userId: w.ownerId,
      name,
      projectIds: [project],
      grantEpoch: PAT_GRANT_EPOCH,
    })
  ).plaintext;

// @direct-test-of packages/core/src/conversations/tree-ledgers.ts
describe('ISS-2288 c132: a seat that may place also reads precedents and asks, and reserves an ask', () => {
  it('a placed master of another project reads both and reserves; a project placed on nothing is refused with nothing written', async () => {
    const conv = await roomThread('PRECroom', 'PRECthread1', [epod]);
    const msg = await said(conv, 'PRECEDENTS hỏi bên mail');
    await placeOn(conv, msg, await pointOn(conv, msg, mail, 'mail answers this'));
    await db.execute(sql`
      INSERT INTO conversation_decisions (conversation_id, project_id, scope_key, subject, subject_key, statement, decided_by_key, evidence, basis, visibility, source_message_id, said_at)
      VALUES (${conv}::uuid, ${mail}::uuid, 'project', 'mail sender name', 'mail-sender-name', 'mail sends as Sidcorp',
              'receiver', ARRAY[${msg}::uuid], 'stated', 'group', ${msg}::uuid, now())`);
    await db.execute(sql`
      INSERT INTO conversation_participants (conversation_id, kind, external_key, label)
      VALUES (${conv}::uuid, 'person', 'u-thanh', 'thanhnh')`);
    const base = `/api/conversations/${conv}/tree`;
    const mailToken = await tokenOf(mail, 'mail-placed-c132');

    const precedents = await api(
      mailToken,
      'GET',
      `${base}/precedents?subject=mail%20sender%20name`,
    );
    expect(precedents.status, JSON.stringify(precedents.body)).toBe(200);
    expect(JSON.stringify(precedents.body)).toContain('mail sends as Sidcorp');
    const reserve = await api(mailToken, 'POST', `${base}/asks`, {
      person: 'u-thanh',
      subject: 'mail sender name change',
      statement: 'Should mail send as Sidcorp Mail instead?',
    });
    expect(reserve.status, JSON.stringify(reserve.body)).toBe(201);
    expect(reserve.body).toMatchObject({ project: mail });
    const asks = await api(mailToken, 'GET', `${base}/asks`);
    expect(asks.status, JSON.stringify(asks.body)).toBe(200);
    expect(asks.body.asks).toEqual([
      expect.objectContaining({ subject: 'mail sender name change' }),
    ]);

    const [org] = await rows<{ org_id: string }>(
      sql`SELECT org_id FROM projects WHERE id = ${epod}::uuid`,
    );
    const third = (
      await createTestProject(w.ownerId, { orgId: String(org?.org_id), name: 'Third' })
    ).id;
    await addProjectMember(third, w.ownerId, 'owner');
    const thirdToken = await tokenOf(third, 'third-unplaced-c132');
    const before = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM conversation_asks WHERE conversation_id = ${conv}::uuid`,
    );
    for (const [method, path, body] of [
      ['GET', `${base}/precedents?subject=mail%20sender%20name`, undefined],
      ['GET', `${base}/asks`, undefined],
      [
        'POST',
        `${base}/asks`,
        { person: 'u-thanh', subject: 'third asks', statement: 'Third asks here?' },
      ],
    ] as const) {
      const r = await api(thirdToken, method, path, body);
      expect(r.status, `${method} ${path} ${JSON.stringify(r.body)}`).toBe(404);
      expect(JSON.stringify(r.body)).toMatch(/not found/);
    }
    const after = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM conversation_asks WHERE conversation_id = ${conv}::uuid`,
    );
    expect(after[0]?.n).toBe(before[0]?.n);
  });
});

describe('ISS-2288 c128: a placed master closes and reads its own point opened in another thread of the chat room', () => {
  it('closes with the call the advice names; another project’s point and another room’s point stay refused', async () => {
    const one = await roomThread('SHAREDroom', 'threadOne', [epod]);
    const two = await roomThread('SHAREDroom', 'threadTwo', [epod]);
    const elsewhere = await roomThread('OTHERroom', 'threadOne', [epod]);
    const opener = await said(two, 'OPENED-IN-TWO mail owes a reply');
    const mailPoint = await pointOn(two, opener, mail, 'mail owes a reply');
    const epodPoint = await pointOn(two, opener, epod, 'EPOD owes its own part');
    const farMsg = await said(elsewhere, 'FAR mail point');
    const farPoint = await pointOn(elsewhere, farMsg, mail, 'mail point of another room');
    const msg = await said(one, 'IN-ONE the same ask again');
    await placeOn(one, msg, mailPoint);
    const base = `/api/conversations/${one}/tree`;
    const mailToken = await tokenOf(mail, 'mail-placed-c128');

    const branch = await api(mailToken, 'GET', `${base}/branch?node=${mailPoint}`);
    expect(branch.status, JSON.stringify(branch.body)).toBe(200);
    for (const node of [epodPoint, farPoint]) {
      const refused = await api(mailToken, 'POST', `${base}/place`, {
        message: msg,
        revision: 2,
        acts: [{ act: 'close', node, state: 'closed' }],
      });
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
      expect(JSON.stringify(refused.body)).toContain(`point ${node} is not one of them`);
      expect((await api(mailToken, 'GET', `${base}/branch?node=${node}`)).status).toBe(403);
    }
    const [{ state: untouched = '' } = { state: '' }] = await rows<{ state: string }>(
      sql`SELECT state FROM conversation_nodes WHERE id = ${epodPoint}::uuid`,
    );
    expect(untouched).toBe('open');
    const close = await api(mailToken, 'POST', `${base}/place`, {
      message: msg,
      revision: 2,
      acts: [{ act: 'close', node: mailPoint, state: 'closed' }],
    });
    expect(close.status, JSON.stringify(close.body)).toBe(201);
    const [{ state = '' } = { state: '' }] = await rows<{ state: string }>(
      sql`SELECT state FROM conversation_nodes WHERE id = ${mailPoint}::uuid`,
    );
    expect(state).toBe('closed');
  });
});

// @direct-test-of packages/core/src/conversations/tree-placed.ts
// @direct-test-of packages/core/src/conversations/tree-routes.ts
describe('ISS-2288 c38-c40, c114, c133, c139: a placed master finishes its own ask and records its decision', () => {
  it('reads its points, marks its ask sent, settles it with an answer from another thread, records a decision; another project’s ask is refused by name', async () => {
    const one = await roomThread('FINISHroom', 'finishOne', [epod]);
    const two = await roomThread('FINISHroom', 'finishTwo', [epod]);
    const elsewhere = await roomThread('FINISHother', 'finishOne', [epod]);
    const msg = await said(one, 'FINISH mail hỏi chị Lan');
    const mailPoint = await pointOn(one, msg, mail, 'mail asks Lan');
    const epodPoint = await pointOn(one, msg, epod, 'EPOD keeps its own part');
    await placeOn(one, msg, mailPoint);
    await db.execute(sql`
      INSERT INTO conversation_participants (conversation_id, kind, external_key, label)
      VALUES (${one}::uuid, 'person', 'u-lan', 'lan')`);
    const lanSays = async (conv: string, text: string) =>
      String(
        (
          await rows<{ id: string }>(
            sql`INSERT INTO conversation_messages (conversation_id, seq, role, content, external_id, author_key)
                VALUES (${conv}::uuid, (SELECT COALESCE(MAX(seq), 0) + 1 FROM conversation_messages WHERE conversation_id = ${conv}::uuid), 'user', ${text}, ${`ext-${conv}-${text}`}, 'u-lan') RETURNING id`,
          )
        )[0]?.id,
      );
    const base = `/api/conversations/${one}/tree`;
    const mailToken = await tokenOf(mail, 'mail-finish-c133');

    const nodes = await api(mailToken, 'GET', `${base}/nodes`);
    expect(nodes.status, JSON.stringify(nodes.body)).toBe(200);
    const seen = (nodes.body.nodes as { id: string }[]).map((n) => n.id);
    expect(seen).toContain(mailPoint);
    expect(seen).not.toContain(epodPoint);

    const reserve = await api(mailToken, 'POST', `${base}/asks`, {
      person: 'u-lan',
      subject: 'mail sender name',
      statement: 'Lan, should mail send as Sidcorp Mail?',
      node: mailPoint,
    });
    expect(reserve.status, JSON.stringify(reserve.body)).toBe(201);
    const ask = String(reserve.body.id);
    const sent = await api(mailToken, 'POST', `${base}/asks/${ask}/sent`, {});
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    await db.execute(
      sql`UPDATE conversation_nodes SET state = 'closed' WHERE id = ${mailPoint}::uuid`,
    );
    const far = await lanSays(elsewhere, 'FINISH answer in another room');
    const wrongRoom = await api(mailToken, 'POST', `${base}/asks/${ask}/settle`, {
      state: 'answered',
      message: far,
    });
    expect(wrongRoom.status, JSON.stringify(wrongRoom.body)).toBe(404);
    expect(JSON.stringify(wrongRoom.body)).toContain('TREE_MESSAGE_UNKNOWN');
    const answer = await lanSays(two, 'FINISH yes, Sidcorp Mail');
    const settled = await api(mailToken, 'POST', `${base}/asks/${ask}/settle`, {
      state: 'answered',
      message: answer,
    });
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    expect(settled.body).toMatchObject({ state: 'answered' });

    const epodAsk = await api(w.owner, 'POST', `${base}/asks`, {
      person: 'u-lan',
      subject: 'EPOD own question',
      statement: 'Lan, EPOD asks its own thing?',
      project: epod,
      node: epodPoint,
    });
    expect(epodAsk.status, JSON.stringify(epodAsk.body)).toBe(201);
    const notOurs = await api(mailToken, 'POST', `${base}/asks/${epodAsk.body.id}/settle`, {
      state: 'withdrawn',
    });
    expect(notOurs.status, JSON.stringify(notOurs.body)).toBe(403);
    expect(JSON.stringify(notOurs.body)).toContain("which is another project's");
    const [{ state = '' } = { state: '' }] = await rows<{ state: string }>(
      sql`SELECT state FROM conversation_asks WHERE id = ${String(epodAsk.body.id)}::uuid`,
    );
    expect(state).toBe('reserved');

    await db.execute(
      sql`UPDATE conversation_nodes SET state = 'open' WHERE id = ${mailPoint}::uuid`,
    );
    const evidence = await lanSays(one, 'FINISH mail sends as Sidcorp Mail from now on');
    const decided = await api(mailToken, 'POST', `${base}/decisions`, {
      decidedBy: 'u-lan',
      subject: 'mail sender name',
      statement: 'Mail sends as Sidcorp Mail',
      evidence: [evidence],
      basis: 'stated',
    });
    expect(decided.status, JSON.stringify(decided.body)).toBe(201);
    expect(decided.body).toMatchObject({ project: mail });
    const named = await api(mailToken, 'POST', `${base}/decisions`, {
      decidedBy: 'u-lan',
      subject: 'EPOD sender',
      statement: 'EPOD sends as EPOD',
      evidence: [evidence],
      basis: 'stated',
      project: epod,
    });
    expect(named.status, JSON.stringify(named.body)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(named.body)).toContain('TREE_PROJECT_INVALID');
  });
});
