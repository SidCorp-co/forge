import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { askingThread } from '../../src/support/case-answer.js';
import { settleOwnerWait } from '../../src/support/owner-settle.js';
import { type RoomRow, roomById, roomsOfProject } from '../../src/support/store.js';
import { postTechnical } from '../../src/support/technical-channel.js';
import { api, userToken } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld, OWNER_ID } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/owner-settle.ts
// @direct-test-of packages/core/src/support/owner-ask-case.ts
// @direct-test-of packages/core/src/support/technical-owes.ts
// @direct-test-of packages/core/src/support/case-answer.ts
// @direct-test-of packages/core/src/support/case-threads.ts
// @direct-test-of packages/core/src/support/case-act.ts
//
// ISS-1717 (ISS-1644, ISS-1686, ISS-1467; owner rulings 2026-12-09): the owner's plain message in the
// project's technical thread settles an ask or a case by id, the master tells a result by the ask id,
// a technical-thread say never takes the case's asking thread from the room that asked, and a case
// reads back what members wrote in the threads linked to it.

const w = new AgentWorld();
let chat: StandInRocketChat;
let OPS = '';
let owner = '';
type Json = Record<string, unknown>;

/** The code a door's outcome was refused with, or 'ok'. */
const refused = (out: { ok: boolean; refusals?: { code: string }[] }) =>
  out.ok ? 'ok' : (out.refusals?.[0]?.code ?? 'none');

const caseOf = async (title: string) => {
  const res = await api(owner, 'POST', `/api/projects/${w.projectId}/cases`, {
    title,
    as: 'room_agent',
    message: 'A user needs the owner to choose.',
    seats: [{ role: 'master' }, { role: 'owner' }, { role: 'asker' }],
    waitOn: { role: 'master' },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const id = String(res.body.id);
  const esc = await api(owner, 'POST', `/api/cases/${id}/messages`, {
    as: 'master',
    body: 'Only the new files, or all of them?',
    waitOn: { role: 'owner' },
    options: [{ label: 'Only the new ones' }, { label: 'All of them' }],
    recommendation: 'Only the new ones',
  });
  expect(esc.status, JSON.stringify(esc.body)).toBe(200);
  return id;
};
const view = async (id: string) =>
  (await api(owner, 'GET', `/api/cases/${id}`)).body as unknown as {
    state: string;
    waitingOn: { role: string } | null;
    log: { by: { role: string }; body: string }[];
  };

/** The shared operations room's record, and the id of a member message there, once the stream recorded it. */
const opsRoom = async (): Promise<RoomRow> => {
  const [r] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${OPS} AND kind = 'operations' LIMIT 1`,
  );
  return (await roomById(String(r?.id))) as RoomRow;
};
const recorded = async (externalId: string) => {
  await expect
    .poll(
      async () =>
        (
          await rows(
            sql`SELECT 1 FROM support_actions WHERE external_id = ${externalId} AND kind = 'message_in'`,
          )
        ).length,
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);
  return externalId;
};

/** The project's technical thread of the shared room, where the owner's plain messages settle what waits on him. */
let tech = '';

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
  chat = w.stand;
  OPS = chat.rid3;
  owner = await userToken(w.ownerId);
  await rows(
    sql`UPDATE project_config_documents SET document = document - 'technicalChannel', revision = revision + 1 WHERE project_id = ${w.projectId}::uuid`,
  );
  const mine = (await roomsOfProject(w.projectId)).find((r) => r.rid === chat.rid);
  const opened = await postTechnical(mine as RoomRow, 'Technical', '/need');
  if (!opened.ok || !opened.value.thread) throw new Error(JSON.stringify(opened));
  tech = opened.value.thread;
  await db.execute(sql`
    INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
    VALUES ('rocketchat', ${namespaceFromServerUrl(chat.serverUrl)}, ${OWNER_ID}, ${w.ownerId}, 'channel_email_match')`);
}, 120_000);

afterAll(() => w.stop());

describe('ISS-1644, ISS-1686: his plain message in the technical thread settles a case by id', () => {
  it('moves it with his message as his own say; refuses another writer, a second settle and a missing target by name', async () => {
    const id = await caseOf('Which files');
    const plain = await recorded(await chat.sayIn(OPS, chat.alice, 'only the new ones', tech));
    expect((await view(id)).waitingOn?.role).toBe('owner');
    const ops = await opsRoom();
    const bobs = await recorded(await chat.sayIn(OPS, chat.bob, 'I decide: all of them', tech));
    expect(refused(await settleOwnerWait(ops, { thread: tech, message: bobs, case: id }))).toBe(
      'SUPPORT_ANSWER_NOT_THE_OWNER',
    );
    expect(refused(await settleOwnerWait(ops, { thread: tech, message: plain }))).toBe(
      'SUPPORT_ASK_TARGET',
    );
    const out = await settleOwnerWait(ops, { thread: tech, message: plain, case: id });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    const after = await view(id);
    expect(after).toMatchObject({ state: 'open', waitingOn: null });
    expect(after.log.at(-1)).toMatchObject({
      by: { role: 'owner' },
      body: expect.stringContaining('only the new ones'),
    });
    expect(refused(await settleOwnerWait(ops, { thread: tech, message: plain, case: id }))).toBe(
      'SUPPORT_ASK_ALREADY_ANSWERED',
    );
  });

  it('tells him in words he can act on where his chat account is no Forge account', async () => {
    await db.execute(sql`DELETE FROM assistant_speaker_links WHERE external_id = ${OWNER_ID}`);
    try {
      const id = await caseOf('Unlinked owner');
      const plain = await recorded(await chat.sayIn(OPS, chat.alice, 'all of them', tech));
      const out = await settleOwnerWait(await opsRoom(), {
        thread: tech,
        message: plain,
        case: id,
      });
      expect(refused(out)).toBe('SUPPORT_ANSWER_NOT_THE_OWNER');
      expect(JSON.stringify(out)).toContain('no Forge account');
      expect((await view(id)).waitingOn?.role).toBe('owner');
    } finally {
      await db.execute(sql`
        INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
        VALUES ('rocketchat', ${namespaceFromServerUrl(chat.serverUrl)}, ${OWNER_ID}, ${w.ownerId}, 'channel_email_match')`);
    }
  });
});

describe('ISS-1686: a say from the technical thread never takes the case away from the thread that asked', () => {
  it('keeps the asking thread as the users-room one, whichever said last', async () => {
    const id = await caseOf('Asking thread');
    const [agentRoom] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE kind = 'support' AND project_id = ${w.projectId}::uuid LIMIT 1`,
    );
    const ops = await opsRoom();
    const handOn = (roomId: string, projectId: string, thread: string, at: string) =>
      db.execute(sql`
        INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, output, created_at)
        VALUES (${roomId}::uuid, ${projectId}::uuid, ${thread}, 'operation', 'session', 'case_say', '{}'::jsonb,
                ${JSON.stringify({ case: id })}::jsonb, ${at}::timestamptz)`);
    await handOn(String(agentRoom?.id), w.projectId, 'users-thread', '2026-12-09T10:00:00Z');
    await handOn(ops.id, ops.projectId, 'technical-thread', '2026-12-09T11:00:00Z');
    expect((await askingThread(id))?.thread).toBe('users-thread');
  });
});

describe('ISS-1717: a case chains the messages of the threads linked to it', () => {
  it('reads back what members wrote in a linked thread since the link; an unknown thread is refused by name', async () => {
    const id = await caseOf('Chained');
    let thread = '';
    let unknownThread: Json = {};
    await w.hear(
      () => chat.say(chat.bob, 'the export misses a column'),
      async (_t, act, message) => {
        thread = message().thread;
        unknownThread = await act({
          action: 'case_say',
          case: id,
          thread: 'no-such-thread',
          body: 'linking',
        });
        const linked = await act({
          action: 'case_say',
          case: id,
          thread,
          body: 'This thread is this need.',
        });
        expect(linked.isError, JSON.stringify(linked)).toBe(false);
      },
    );
    expect(code(unknownThread)).toBe('SUPPORT_THREAD_UNKNOWN');
    let read: Json = {};
    await w.hear(
      () => chat.say(chat.bob, 'also the size column is gone', thread),
      async (_t, act) => {
        read = await act({ action: 'case_read', case: id });
      },
    );
    expect(read.isError, JSON.stringify(read)).toBe(false);
    expect(JSON.stringify(read)).toContain('also the size column is gone');
  });
});

describe('ISS-1853: a room agent takes a case off the owner seat by citing his own message in its thread', () => {
  it("moves it with his message; no message, or another person's, stays refused CASE_NOT_YOURS_TO_MOVE naming what is missing", async () => {
    const id = await caseOf('Owner answered in thread');
    const results: Json[] = [];
    await w.hear(
      () => chat.say(chat.bob, 'what happened to the old files? (user)'),
      async (_t, act, message) => {
        const thread = message().thread;
        const link = await act({ action: 'case_say', case: id, thread, body: 'Asking him.' });
        expect(link.isError, JSON.stringify(link)).toBe(false);
        const his = await recorded(
          await chat.sayIn(chat.rid, chat.alice, 'still used, keep them', thread),
        );
        const other = await recorded(
          await chat.sayIn(chat.rid, chat.bob, 'I think drop them', thread),
        );
        const base = {
          action: 'case_say',
          case: id,
          thread,
          body: 'He said keep them.',
          waitOn: { role: 'master' },
        };
        results.push(await act({ ...base }));
        results.push(await act({ ...base, ownerMessage: other }));
        results.push(await act({ ...base, ownerMessage: 'no-such-message' }));
        expect((await view(id)).waitingOn?.role).toBe('owner');
        results.push(await act({ ...base, ownerMessage: his }));
      },
    );
    for (const refusedOne of results.slice(0, 3)) {
      expect(code(refusedOne)).toBe('CASE_NOT_YOURS_TO_MOVE');
    }
    expect(JSON.stringify(results[0])).toContain('ownerMessage');
    expect(JSON.stringify(results[1])).toContain('written by');
    expect(JSON.stringify(results[2])).toContain("owner's own message");
    expect(results[3]?.isError, JSON.stringify(results[3])).toBe(false);
    expect(await view(id)).toMatchObject({ state: 'waiting', waitingOn: { role: 'master' } });
  });
});
