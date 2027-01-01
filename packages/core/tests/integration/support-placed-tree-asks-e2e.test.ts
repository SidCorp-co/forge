// ISS-2288: a master placed on a shared room's message reads, asks, closes and settles its own points.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { widenConversationScope } from '../../src/conversations/index.js';
import { mintPat } from '../../src/credentials/pat.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, bindTestRunner, createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let epod = '';
let mail = '';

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
}, 240_000);

afterAll(() => w.stop());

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
      // ISS-2288 c114, c133: refused by name, never a bare `project not found`
      expect(JSON.stringify(r.body)).toContain('gives this credential no standing');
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

    // c38, c40: the room's home project, by a token limited to itself, is refused another project's ask
    await db.execute(
      sql`UPDATE conversation_nodes SET state = 'open' WHERE id = ${mailPoint}::uuid`,
    );
    const second = await api(mailToken, 'POST', `${base}/asks`, {
      person: 'u-lan',
      subject: 'mail footer',
      statement: 'Lan, does mail keep its footer?',
      node: mailPoint,
    });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    const epodToken = await tokenOf(epod, 'epod-home-c40');
    const byHome = await api(epodToken, 'POST', `${base}/asks/${second.body.id}/settle`, {
      state: 'answered',
      message: answer,
    });
    expect(
      byHome.status,
      `red: the home project settled mail's ask ${JSON.stringify(byHome.body)}`,
    ).toBe(403);
    expect(JSON.stringify(byHome.body)).toContain("which is another project's");
    const [{ state: kept = '' } = { state: '' }] = await rows<{ state: string }>(
      sql`SELECT state FROM conversation_asks WHERE id = ${String(second.body.id)}::uuid`,
    );
    expect(kept, 'nothing written').toBe('reserved');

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
