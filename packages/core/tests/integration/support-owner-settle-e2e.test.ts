import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { askingThread } from '../../src/support/case-answer.js';
import { tellRoomAgent } from '../../src/support/master-tell.js';
import { settleOwnerWait } from '../../src/support/owner-settle.js';
import { type RoomRow, roomById } from '../../src/support/store.js';
import { api, userToken } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld, OWNER_ID } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/owner-settle.ts
// @direct-test-of packages/core/src/support/owner-answer.ts
// @direct-test-of packages/core/src/support/owner-ask-case.ts
// @direct-test-of packages/core/src/support/technical-owes.ts
// @direct-test-of packages/core/src/support/master-tell.ts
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

/** An ask put to him for `caseId` from the asker's thread, as the agent puts it: answers the ask's row and its line. */
async function askFrom(caseId: string, said: string) {
  let thread = '';
  await w.hear(
    () => chat.say(chat.bob, `${said} (user)`),
    async (_t, act, message) => {
      thread = message().thread;
      const out = await act({ action: 'ask_owner', thread, question: said, case: caseId });
      expect(out.isError, JSON.stringify(out)).toBe(false);
    },
  );
  const line = chat.linesIn(OPS).find((l) => l.tmid && l.text.endsWith(said));
  if (!line) throw new Error(`no ask line "${said}"`);
  const [ask] = await rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE kind = 'routed' AND tool = 'ask_owner' AND thread = ${thread} ORDER BY created_at DESC LIMIT 1`,
  );
  return { thread, line, ask: String(ask?.id) };
}

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
  chat = w.stand;
  OPS = chat.rid3;
  owner = await userToken(w.ownerId);
  await db.execute(sql`
    INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
    VALUES ('rocketchat', ${namespaceFromServerUrl(chat.serverUrl)}, ${OWNER_ID}, ${w.ownerId}, 'channel_email_match')`);
}, 120_000);

afterAll(() => w.stop());

describe('ISS-1686: his plain message in the technical thread settles an ask by id', () => {
  it('settles it citing his message, in the asker thread; refuses an unknown, a second and another writer by name', async () => {
    const { thread, line, ask } = await askFrom(
      await caseOf('Old files'),
      'Re-export the old files too?',
    );
    // his plain message: no reply to the ask's line, so the line-reply path takes it as none
    const plain = await recorded(
      await chat.sayIn(OPS, chat.alice, 'only the new ones please', line.tmid),
    );
    const ops = await opsRoom();
    const asked = { thread: line.tmid as string, message: plain };
    // nobody else's message answers, whatever it says
    const bobs = await recorded(
      await chat.sayIn(OPS, chat.bob, 'I decide: all of them', line.tmid),
    );
    expect(refused(await settleOwnerWait(ops, { ...asked, ask, message: bobs }))).toBe(
      'SUPPORT_ANSWER_NOT_THE_OWNER',
    );
    expect(refused(await settleOwnerWait(ops, { ...asked, ask: crypto.randomUUID() }))).toBe(
      'SUPPORT_ASK_UNKNOWN',
    );
    const answer = await w.hear(async () => {
      const out = await settleOwnerWait(ops, { ...asked, ask });
      expect(out.ok, JSON.stringify(out)).toBe(true);
      return plain;
    });
    expect(answer.message.thread).toBe(thread);
    expect(answer.message.answersYourQuestion).toContain('Re-export the old files too?');
    // one ask has one answer
    expect(refused(await settleOwnerWait(ops, { ...asked, ask }))).toBe(
      'SUPPORT_ASK_ALREADY_ANSWERED',
    );
  });

  it('refuses an ask put by another project, naming it, and settles nothing', async () => {
    const { line, ask } = await askFrom(await caseOf('Another'), 'Keep the cache warm tonight?');
    const plain = await recorded(await chat.sayIn(OPS, chat.alice, 'yes keep it', line.tmid));
    const ops = await opsRoom();
    await db.execute(
      sql`UPDATE support_actions SET project_id = ${ops.projectId}::uuid WHERE id = ${ask}::uuid`,
    );
    const out = await settleOwnerWait(ops, { thread: line.tmid as string, message: plain, ask });
    expect(refused(out)).toBe('SUPPORT_ASK_OTHER_PROJECT');
    await db.execute(
      sql`UPDATE support_actions SET project_id = ${w.projectId}::uuid WHERE id = ${ask}::uuid`,
    );
  });
});

describe('ISS-1644: his plain message settles a case that waits on his seat', () => {
  it('leaves the case waiting under the line-reply path and moves it by id, as his own say', async () => {
    const id = await caseOf('Which files');
    const { line } = await askFrom(id, 'Which files should be re-exported?');
    const plain = await recorded(await chat.sayIn(OPS, chat.alice, 'only the new ones', line.tmid));
    expect((await view(id)).waitingOn?.role).toBe('owner');
    const ops = await opsRoom();
    const out = await settleOwnerWait(ops, {
      thread: line.tmid as string,
      message: plain,
      case: id,
    });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    const after = await view(id);
    expect(after).toMatchObject({ state: 'open', waitingOn: null });
    expect(after.log.at(-1)).toMatchObject({
      by: { role: 'owner' },
      body: expect.stringContaining('only the new ones'),
    });
    // it no longer waits on him: a second settle is refused by name
    expect(
      refused(
        await settleOwnerWait(ops, { thread: line.tmid as string, message: plain, case: id }),
      ),
    ).toBe('SUPPORT_ASK_ALREADY_ANSWERED');
  });

  it('tells him in words he can act on where his chat account is no Forge account', async () => {
    await db.execute(sql`DELETE FROM assistant_speaker_links WHERE external_id = ${OWNER_ID}`);
    try {
      const id = await caseOf('Unlinked owner');
      const { line } = await askFrom(id, 'Unlinked: all files?');
      const plain = await recorded(await chat.sayIn(OPS, chat.alice, 'all of them', line.tmid));
      const out = await settleOwnerWait(await opsRoom(), {
        thread: line.tmid as string,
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

describe('ISS-1686: the master tells a result by the ask id', () => {
  it('reaches the thread that asked it; an unknown id and another project are refused by name', async () => {
    const { thread, ask } = await askFrom(await caseOf('Result'), 'Is the export fixed?');
    const master = { userId: w.ownerId, projectId: w.projectId };
    const told = await tellRoomAgent(master, {
      ask,
      facts: 'The export is fixed since this morning.',
    });
    expect(told.ok, JSON.stringify(told)).toBe(true);
    const [row] = await rows<{ thread: string }>(
      sql`SELECT thread FROM support_actions WHERE tool = 'master_tell' ORDER BY created_at DESC LIMIT 1`,
    );
    expect(row?.thread).toBe(thread);
    // ISS-1553: a result already told is corrected by a second tell on the same thread, never refused for being one
    const corrected = await tellRoomAgent(master, {
      thread,
      facts: 'Correction: it was fixed this afternoon, not this morning.',
    });
    expect(corrected.ok, JSON.stringify(corrected)).toBe(true);
    expect(
      (
        await rows(
          sql`SELECT 1 FROM support_actions WHERE tool = 'master_tell' AND thread = ${thread}`,
        )
      ).length,
    ).toBe(2);
    const unknown = await tellRoomAgent(master, { ask: crypto.randomUUID(), facts: 'x facts' });
    expect(refused(unknown)).toBe('SUPPORT_ASK_UNKNOWN');
    const ops = await opsRoom();
    const other = await tellRoomAgent(
      { userId: w.ownerId, projectId: ops.projectId },
      { ask, facts: 'x facts' },
    );
    expect(refused(other)).toBe('SUPPORT_ASK_OTHER_PROJECT');
  });
});

describe('ISS-1686: a say from the technical thread never takes the case away from the thread that asked', () => {
  it('keeps the asking thread as the users-room one, whichever said last', async () => {
    const id = await caseOf('Asking thread');
    const [agentRoom] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE kind = 'agent' LIMIT 1`,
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
    const { line } = await askFrom(id, 'Keep the old files?');
    const his = await recorded(
      await chat.sayIn(OPS, chat.alice, 'still used, keep them', line.tmid),
    );
    const other = await recorded(await chat.sayIn(OPS, chat.bob, 'I think drop them', line.tmid));
    const results: Json[] = [];
    await w.hear(
      () => chat.say(chat.bob, 'what happened to the old files? (user)'),
      async (_t, act, message) => {
        const thread = message().thread;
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
