import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { insertAction, type RoomRow, roomsOfProject } from '../../src/support/store.js';
import { postTechnical } from '../../src/support/technical-channel.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, bindTestRunner, createTestProject, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';

// @direct-test-of packages/core/src/support/owner-answer.ts
// @direct-test-of packages/core/src/support/inbound.ts
// @direct-test-of packages/core/src/support/technical-thread-room.ts
// @direct-test-of packages/core/src/support/technical-owes.ts
// @direct-test-of packages/core/src/support/prompt.ts
// @direct-test-of packages/core/src/support/service.ts
//
// ISS-1603: the owner's message in his project's technical thread of the shared operations room opens
// ONE turn, in that thread, and its reply is posted there. It was recorded as a `message_in` into a
// thread of every users' room holding an ask of his (`owner-answer.ts:tellSeveralWait`), each opening
// a turn whose reply landed in a stale users' thread, so the thread he wrote in heard nothing. A
// message written in a users' room still opens that room's own thread's turn alone.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const BABO = {
  name: 'babo',
  persona: 'You are Babo. You coordinate Forge and delivery for the team.',
  grants: ['read'],
};

const w = new AgentWorld();
let ops = '';
let tech = '';
let agentRooms: RoomRow[] = [];
let shared: RoomRow;
let seq = 0;

beforeAll(async () => {
  await w.openAgent();
  ops = w.stand.rid3;
  const [home] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const sibling = await createTestProject(w.ownerId, { orgId: String(home?.org_id) });
  await addProjectMember(sibling.id, w.ownerId, 'owner');
  // the operations room's session runs on the same paired box
  await bindTestRunner(sibling.id, w.box.deviceId);
  await rows(
    sql`UPDATE runners SET last_seen_at = now() WHERE device_id = ${w.box.deviceId}::uuid`,
  );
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
  await rows(
    sql`UPDATE project_config_documents SET document = document - 'technicalChannel', revision = revision + 1 WHERE project_id = ${w.projectId}::uuid`,
  );
  agentRooms = (await roomsOfProject(w.projectId)).filter(
    (r) => r.rid === w.stand.rid || r.rid === w.stand.rid2,
  );
  const theirs = (await roomsOfProject(sibling.id)).find((r) => r.rid === ops);
  if (agentRooms.length < 2 || !theirs) throw new Error('two bound rooms and the shared room');
  shared = theirs;
  const opened = await postTechnical(agentRooms[0] as RoomRow, 'Technical', '/need');
  if (!opened.ok || !opened.value.thread) throw new Error(JSON.stringify(opened));
  tech = opened.value.thread;
}, 120_000);

afterAll(() => w.stop());

/** An ask of the owner that a users' room put in his technical thread, as askOwner records it. */
async function plantAsk(room: RoomRow, thread: string, question: string) {
  const id = `m-ask-${++seq}`;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread,
    kind: 'routed',
    actorKind: 'session',
    tool: 'ask_owner',
    input: { question, record: null, issueId: null },
    output: {
      owner: 'u-alice',
      mentioned: true,
      channel: 'thread',
      rid: ops,
      thread: tech,
      messageId: id,
    },
    externalId: id,
  });
}

/** What reached the users' rooms of the project for the message `id`: records and lines. */
const reachedRooms = async (id: string) =>
  rows<{ rid: string; thread: string }>(sql`
    SELECT r.rid, a.thread FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE a.kind = 'message_in' AND r.id IN (${sql.join(
       agentRooms.map((r) => sql`${r.id}::uuid`),
       sql`, `,
     )})
       AND (a.external_id = ${id} OR a.external_id LIKE ${`owner-answer-several:${id}:%`})`);

describe('ISS-1623: the owner’s DM with the bot is no technical channel', () => {
  it('settles an ask whose Forge question is answered or void: his reply to its line reaches no room agent', async () => {
    const room = agentRooms[0] as RoomRow;
    const turnsBefore = w.box.turns.length;
    for (const status of ['answered', 'void'] as const) {
      const q = crypto.randomUUID();
      await rows(sql`
        INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps)
        VALUES (${q}::uuid, ${room.projectId}::uuid, ${status}, 'human',
                ${JSON.stringify([{ round: 1, prompt: 'Done yet?' }])}::jsonb)`);
      const id = `m-ask-closed-${status}`;
      await insertAction({
        roomId: room.id,
        projectId: room.projectId,
        conversationId: null,
        thread: `T-closed-${status}`,
        kind: 'routed',
        actorKind: 'session',
        tool: 'ask_owner',
        input: { question: `Done yet (${status})?`, record: null, issueId: null, questionId: q },
        output: {
          owner: 'u-alice',
          mentioned: true,
          channel: 'thread',
          rid: ops,
          thread: tech,
          messageId: tech,
        },
        externalId: id,
      });
      const said = await w.stand.sayIn(ops, w.stand.alice, `Sửa xong chưa (${status})`, tech);
      await w.settleWarm();
      const reached = await rows<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM support_actions
         WHERE room_id = ${room.id}::uuid AND kind = 'message_in' AND external_id = ${said}`);
      expect(reached[0]?.n, `${status} question's ask took his message`).toBe(0);
    }
    await w.settleWarm();
    expect(w.box.turns.length).toBeGreaterThanOrEqual(turnsBefore);
  });

  it('reaches no room agent, even where an ask of his was left waiting in that DM', async () => {
    const dm = 'D-alice';
    const id = 'm-ask-dm-legacy';
    for (const room of agentRooms) {
      await insertAction({
        roomId: room.id,
        projectId: room.projectId,
        conversationId: null,
        thread: `T-dm-${room.rid}`,
        kind: 'routed',
        actorKind: 'session',
        tool: 'ask_owner',
        input: {
          question: `Is the DM question for ${room.rid} settled?`,
          record: null,
          issueId: null,
        },
        output: {
          owner: 'u-alice',
          mentioned: false,
          channel: 'dm',
          rid: dm,
          thread: null,
          messageId: id,
        },
        externalId: `${id}-${room.rid}`,
      });
    }
    const turnsBefore = w.box.turns.length;
    const said = await w.stand.sayIn(dm, w.stand.alice, 'yes, go ahead');
    await w.settleWarm();
    const reached = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM support_actions
       WHERE kind = 'message_in' AND (external_id = ${said} OR external_id LIKE ${`owner-answer-several:${said}:%`})`);
    expect(reached[0]?.n).toBe(0);
    expect(w.box.turns.slice(turnsBefore).filter((t) => t.messages.length > 0)).toEqual([]);
  });
});

describe('ISS-1603: a technical-channel message opens one turn, in the technical thread', () => {
  it('answers the owner’s mention in the technical thread there, once, and opens nothing in either bound room', async () => {
    // two bound rooms each hold an ask of his in the technical thread, and he replies to neither
    let askerThreads = 0;
    for (const room of agentRooms) {
      await plantAsk(room, `T-old-${++askerThreads}`, `Is the release ready, ${room.rid}?`);
    }
    const linesBefore = [w.stand.rid, w.stand.rid2].map((r) => w.stand.linesIn(r).length);
    const turnsBefore = w.box.turns.length;
    let replied: Record<string, unknown> = {};
    const heard = await w.hear(
      () => w.stand.sayIn(ops, w.stand.alice, '@supportbot where does the checkout stand?', tech),
      async (_t, act, message) => {
        replied = await act({
          action: 'reply',
          thread: String(message().thread),
          text: 'Checked: the checkout holds.',
        });
      },
    );
    expect(replied.isError, JSON.stringify(replied)).toBe(false);
    // its turn is the technical thread's, and its reply is posted there
    expect(heard.message.thread).toBe(tech);
    await w.untilLine(ops, tech, (t) => t.includes('the checkout holds'));
    // nothing was recorded in, nor posted to, any bound room by that mention
    expect(await reachedRooms(heard.id)).toEqual([]);
    expect([w.stand.rid, w.stand.rid2].map((r) => w.stand.linesIn(r).length)).toEqual(linesBefore);
    // and no other turn opened over it
    await w.settleWarm();
    const opened = w.box.turns.slice(turnsBefore).filter((t) => t.messages.length > 0);
    expect(opened, JSON.stringify(opened.map((t) => t.messages))).toHaveLength(1);
    expect(new Set(opened[0]?.messages.map((m) => m.thread))).toEqual(new Set([tech]));
  });

  it('hands that turn the asks and cases waiting on him, as facts, so it can answer from them', async () => {
    const heard = await w.hear(() =>
      w.stand.sayIn(ops, w.stand.alice, '@supportbot what waits on me?', tech),
    );
    for (const r of agentRooms)
      expect(heard.turn.text).toContain(`Is the release ready, ${r.rid}?`);
  });

  it('still opens only its own thread’s turn for a message written in a users’ room', async () => {
    const heard = await w.hear(() =>
      w.stand.sayIn(w.stand.rid, w.stand.bob, '@supportbot is the shop up?'),
    );
    expect(heard.message.thread).toBeTruthy();
    const other = agentRooms.find((r) => r.rid === w.stand.rid2) as RoomRow;
    const copies = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM support_actions
       WHERE kind = 'message_in' AND room_id = ${other.id}::uuid AND external_id = ${heard.id}`);
    expect(copies[0]?.n).toBe(0);
    expect(
      await rows(sql`
      SELECT 1 FROM support_actions WHERE room_id = ${shared.id}::uuid AND external_id = ${heard.id}`),
    ).toEqual([]);
  });

  it('lets the technical thread’s turn read a bound users’ room thread, and answer only in its own', async () => {
    const reported = await w.hear(() =>
      w.stand.sayIn(w.stand.rid, w.stand.bob, '@supportbot the nightly sync broke'),
    );
    const roomThread = String(reported.message.thread);
    let read: Record<string, unknown> = {};
    await w.hear(
      () =>
        w.stand.sayIn(
          ops,
          w.stand.alice,
          `@supportbot see what bob reported (${roomThread})`,
          tech,
        ),
      async (_t, act) => {
        read = await act({ action: 'thread', thread: roomThread });
      },
    );
    expect(read.isError, JSON.stringify(read)).toBe(false);
    expect(JSON.stringify(read)).toContain('nightly sync broke');
  });
});
