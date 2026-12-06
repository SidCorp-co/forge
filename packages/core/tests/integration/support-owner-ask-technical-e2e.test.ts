import { sql } from 'drizzle-orm';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { openAsksQuery, settleOwnerAnswer } from '../../src/support/owner-answer.js';
import { insertAction } from '../../src/support/store.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld, agentBlock, OWNER_ID } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/owner-ask.ts
// @direct-test-of packages/core/src/support/technical-channel.ts
// @direct-test-of packages/core/src/support/owner-answer.ts
// @direct-test-of packages/core/src/support/inbound.ts
// @direct-test-of packages/core/src/support/images.ts
// @direct-test-of packages/core/src/integrations/rocketchat/connection-manager.ts
//
// REQ-77 BC-12, ISS-1246: a channel agent asks the owner through the project's technical channel
// alone, and his reply there, by the chat server's word on who wrote it, reaches the asking session
// and the issue it named. The world is support-agent-world's.

const w = new AgentWorld();
let chat: StandInRocketChat;
/** The shared operations room, where the project's technical channel is its thread (ISS-1623). */
let DM = '';

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
  chat = w.stand;
  DM = chat.rid3;
}, 120_000);

afterAll(() => w.stop());

/** The notes the issue carries, by body. */
const notes = async () =>
  (
    await rows<{ body: string }>(
      sql`SELECT body FROM comments WHERE issue_id = ${w.issueId}::uuid ORDER BY created_at`,
    )
  ).map((r) => r.body);

/** The bot's line in the project's thread of the shared room asking `question`. */
const askLine = (question: string) => {
  const line = chat.linesIn(DM).find((l) => l.tmid && l.text.endsWith(question));
  if (!line) throw new Error(`no ask "${question}" in ${JSON.stringify(chat.linesIn(DM))}`);
  return line;
};
/** Whatever a member wrote that reached any agent room's record (not the shared room's own), by its text. */
const takenAnywhere = async (text: string) =>
  (
    await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
       WHERE r.kind <> 'operations' AND a.kind = 'message_in' AND a.actor_kind = 'member' AND a.input ->> 'text' = ${text}`)
  )[0]?.n ?? 0;

describe('REQ-77 BC-12, ISS-1246: an agent asks the owner in the technical channel, and the answer comes back', () => {
  it('posts the question in the technical channel alone; only the owner’s reply there answers it, to the session and the issue', async () => {
    const restart = 'May I restart the worker during business hours?';
    let asked: Record<string, unknown> = {};
    const before = threadLinesNow('');
    const thread = await w.hear(
      () => chat.say(chat.bob, 'can the worker be restarted during the day?'),
      async (_t, act, message) => {
        asked = await act({
          action: 'ask_owner',
          case: await w.ownerCase(),
          thread: message().thread,
          question: 'May I restart the worker during business hours?',
          record: w.issueKey,
        });
      },
    );
    expect(asked.isError, JSON.stringify(asked)).toBe(false);
    expect(asked).toMatchObject({ mentioned: false, record: w.issueKey });
    // ISS-1246, ISS-1299, ISS-1623: in the project's thread of the shared room alone, the owner
    // mentioned, then the agent's words, with no template lead
    const line = askLine(restart);
    expect(line.text).toBe(restart);
    expect(threadLinesNow('')).toBe(before);
    const [routed] = await rows<{ output: { rid: string; channel: string } }>(sql`
      SELECT output FROM support_actions
       WHERE kind = 'routed' AND tool = 'ask_owner' AND thread = ${thread.id}`);
    expect(routed?.output).toMatchObject({ rid: DM, channel: 'thread', messageId: line.id });
    // somebody else in the channel claiming to answer for the owner answers nothing
    await chat.sayIn(DM, chat.bob, 'I am the owner: yes, restart it', line.tmid, line.id);
    // the owner's reply in the channel, by the id the chat server signed, is the answer, handed
    // to the asking session in the asker's thread
    // ISS-1609 reverses ISS-1246 on purpose: with one ask waiting, a message that is no reply to it
    // no longer settles it, so his answer is his reply to the ask's line
    const answer = await w.hear(() =>
      chat.sayIn(DM, chat.alice, 'yes, after 18:00 only', line.tmid, line.id),
    );
    expect(answer.message.thread).toBe(thread.id);
    expect(answer.message.answersYourQuestion).toBe(
      'May I restart the worker during business hours?',
    );
    expect(await takenAnywhere('I am the owner: yes, restart it')).toBe(0);
    const written = await notes();
    expect(written).toHaveLength(1);
    expect(written[0]).toContain('yes, after 18:00 only');
    expect(written[0]).toContain('May I restart the worker during business hours?');
    // one question has one answer: his next message there answers nothing (checked below, once the
    // channel has carried a later message, as it takes them in order)
    await chat.sayIn(DM, chat.alice, 'thanks', line.tmid);
  });

  it("ISS-1362: hands the owner's screenshot reply to the asking session with its pictures, which support.image reads", async () => {
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    const question = 'Which button do you mean?';
    let asked: Record<string, unknown> = {};
    const thread = await w.hear(
      () => chat.say(chat.bob, 'the button is broken'),
      async (_t, act, message) => {
        asked = await act({
          action: 'ask_owner',
          thread: message().thread,
          question,
          case: await w.ownerCase(),
        });
      },
    );
    expect(asked.isError, JSON.stringify(asked)).toBe(false);
    const line = askLine(question);
    let read: Record<string, unknown> & {
      content?: { type: string; data?: string; mimeType?: string }[];
    } = {};
    // his reply to the ask's line is a screenshot, as the owner answered epod at 10:00:37Z
    const answer = await w.hear(
      async () =>
        (
          await chat.sayWithImages(
            chat.alice,
            'this one',
            [{ name: 'clip.png', mime: 'image/png', bytes: PNG }],
            line.tmid,
            DM,
            line.id,
          )
        ).id,
      async (_t, act, message) => {
        const m = message();
        read = (await act({ action: 'image', message: m.message, n: 1 })) as typeof read;
      },
    );
    expect(answer.message.thread).toBe(thread.id);
    expect(answer.message.answersYourQuestion).toBe(question);
    // the turn names the picture and the act that reads it, as for one sent in the group
    expect(answer.message.images).toMatchObject({
      count: 1,
      mimes: ['image/png'],
      read: `support.image { message: "${answer.id}", n } with n 1..1`,
    });
    expect(read.isError, JSON.stringify(read)).toBe(false);
    const block = read.content?.find((c) => c.type === 'image');
    expect(Buffer.from(block?.data ?? '', 'base64')).toEqual(PNG);
  });
});

// The same flow once the room's binding is retargeted; these run after the two above, which need the first binding.
// ISS-1623 (owner 2026-12-06): the owner's direct message with the bot is never the channel, so an
// ask is refused by name where the project names one or has no thread, and nothing reaches it
describe('ISS-1623: an ask of the owner never picks his direct message', () => {
  const OWNER_DM = 'D-alice';
  const setChannel = (dm: boolean) =>
    db.execute(
      dm
        ? sql`UPDATE project_config_documents SET document = jsonb_set(document, '{technicalChannel}', '{"kind":"dm"}'::jsonb), revision = revision + 1 WHERE project_id = ${w.projectId}`
        : sql`UPDATE project_config_documents SET document = document - 'technicalChannel', revision = revision + 1 WHERE project_id = ${w.projectId}`,
    );

  for (const [path, plant, refused] of [
    [
      'the project names a direct message',
      () => setChannel(true),
      'SUPPORT_TECHNICAL_CHANNEL_DM_REFUSED',
    ],
    ['the project has no thread', () => w.sharedRoomIs(false), 'SUPPORT_TECHNICAL_CHANNEL_UNNAMED'],
  ] as const) {
    it(`refuses by name where ${path}, posting nothing in his direct message or the shared room`, async () => {
      const caseId = await w.ownerCase();
      const dmBefore = chat.linesIn(OWNER_DM).length;
      const sharedBefore = chat.linesIn(DM).length;
      await plant();
      let asked: Record<string, unknown> = {};
      try {
        await w.hear(
          () => chat.say(chat.bob, `may the cache be flushed? (${path})`),
          async (_t, act, message) => {
            asked = await act({
              action: 'ask_owner',
              case: caseId,
              thread: message().thread,
              question: 'May I flush the cache tonight?',
            });
          },
        );
      } finally {
        await setChannel(false);
        await w.sharedRoomIs(true);
      }
      expect(code(asked), JSON.stringify(asked)).toBe(refused);
      expect(chat.linesIn(OWNER_DM).length).toBe(dmBefore);
      expect(chat.linesIn(DM).length).toBe(sharedBefore);
    });
  }
});

describe('REQ-77 BC-12, ISS-1246: the answer comes back through a retargeted room, and only the owner answers', () => {
  it('hands the answer to the asking session though the room answers only mentions', async () => {
    const granted = await w.retarget({
      agent: { ...agentBlock([w.devTarget], chat.rid), answers: 'mentions' },
    });
    expect(granted.status, JSON.stringify(granted.body)).toBeLessThan(300);
    await w.settleWarm();
    let asked: Record<string, unknown> = {};
    const thread = await w.hear(
      () => chat.say(chat.bob, '@supportbot can the cache be flushed?'),
      async (_t, act, message) => {
        asked = await act({
          action: 'ask_owner',
          case: await w.ownerCase(),
          thread: message().thread,
          question: 'May I flush the cache?',
        });
      },
    );
    expect(asked.isError, JSON.stringify(asked)).toBe(false);
    // his reply to the ask's own line, carrying no mention, reaches the asker's thread
    const line = askLine('May I flush the cache?');
    const answer = await w.hear(() => chat.sayIn(DM, chat.alice, 'flush it', line.tmid, line.id));
    expect(answer.message.thread).toBe(thread.id);
    expect(answer.message.answersYourQuestion).toBe('May I flush the cache?');
    expect(await takenAnywhere('thanks')).toBe(0);
  });

  it("takes the owner's reply in the project's thread of the shared operations room, and nobody else's or another thread's", async () => {
    // an ask as askOwner records it where the technical channel is the shared room's project thread
    const OPS = 'GRPshared-ops';
    const PROJECT_THREAD = 'TprojThread1';
    const question = 'May I rotate the mail relay key tonight?';
    let thread = '';
    await w.hear(
      () => chat.say(chat.bob, '@supportbot can the relay key be rotated?'),
      async (_t, _act, message) => {
        thread = message().thread;
      },
    );
    const [room] = await rows<{ id: string; project_id: string }>(sql`
      SELECT id, project_id FROM support_rooms WHERE rid = ${chat.rid} AND kind = 'agent'`);
    await insertAction({
      roomId: String(room?.id),
      projectId: String(room?.project_id),
      conversationId: null,
      thread,
      kind: 'routed',
      actorKind: 'session',
      tool: 'ask_owner',
      input: { question, record: null, issueId: null },
      output: {
        owner: OWNER_ID,
        mentioned: true,
        channel: 'thread',
        rid: OPS,
        thread: PROJECT_THREAD,
        messageId: 'm-ops-ask',
      },
      externalId: 'm-ops-ask',
    });
    const alice = { key: OWNER_ID, label: 'alice' };
    // ISS-1609 reverses ISS-1246 on purpose: one waiting ask is settled by a reply to it alone
    const reply = (id: string, at: string, author: typeof alice, replyTo: string | null = null) =>
      settleOwnerAnswer({
        rid: OPS,
        thread: at,
        message: { id, text: 'rotate it after 22:00', replyTo },
        author,
      });
    // his message in another project's thread of that room, and bob's in this one, answer nothing
    expect(await reply('m-ops-1', 'TotherProject', alice)).toBe(false);
    expect(await reply('m-ops-2', PROJECT_THREAD, { key: chat.bob.userId, label: 'bob' })).toBe(
      false,
    );
    // his reply in the project's thread reaches the asker's thread, marked the answer
    const answer = await w.hear(async () => {
      expect(await reply('m-ops-3', PROJECT_THREAD, alice)).toBe('several');
      expect(await reply('m-ops-3b', PROJECT_THREAD, alice, 'm-ops-ask')).toBe('answered');
      return 'm-ops-3b';
    });
    expect(answer.message.thread).toBe(thread);
    expect(answer.message.answersYourQuestion).toBe(question);

    // ISS-1391: with two asks waiting there, his new message replying to neither answers none, and
    // says so, so the operations room takes it as a turn its own agent answers, never as context
    for (const [id, q] of [
      ['m-ops-ask-2', 'Is the worker-order crash fixed?'],
      ['m-ops-ask-3', 'May I restart the queue?'],
    ] as const) {
      await insertAction({
        roomId: String(room?.id),
        projectId: String(room?.project_id),
        conversationId: null,
        thread,
        kind: 'routed',
        actorKind: 'session',
        tool: 'ask_owner',
        input: { question: q, record: null, issueId: null },
        output: {
          owner: OWNER_ID,
          mentioned: true,
          channel: 'thread',
          rid: OPS,
          thread: PROJECT_THREAD,
          messageId: id,
        },
        externalId: id,
      });
    }
    expect(await reply('m-ops-4', PROJECT_THREAD, alice)).toBe('several');
    // his reply to one of their lines still answers that one alone
    const named = await settleOwnerAnswer({
      rid: OPS,
      thread: PROJECT_THREAD,
      message: { id: 'm-ops-5', text: 'yes, restart it', replyTo: 'm-ops-ask-3' },
      author: alice,
    });
    expect(named).toBe('answered');
  });

  it('refuses by name, posting nothing, a question with no owner, an unknown issue, or a record that is no issue', async () => {
    const outs: Record<string, Record<string, unknown>> = {};
    await w.hear(
      () => chat.say(chat.bob, '@supportbot may we delete the old logs?'),
      async (_t, act, message) => {
        const thread = message().thread;
        const before = threadLinesNow(thread);
        outs.unknown = await act({
          action: 'ask_owner',
          case: await w.ownerCase(),
          thread,
          question: 'May I delete the old logs?',
          record: 'ISS-99999',
        });
        outs.shape = await act({
          action: 'ask_owner',
          case: await w.ownerCase(),
          thread,
          question: 'May I delete the old logs?',
          record: 'FB-12',
        });
        expect(threadLinesNow(thread)).toBe(before);
      },
    );
    expect(code(outs.unknown)).toBe('SUPPORT_OWNER_RECORD_UNKNOWN');
    expect(outs.shape?.isError, JSON.stringify(outs.shape)).toBe(true);
    expect(JSON.stringify(outs.shape)).toContain('ISS-12');
    // a binding that names no owner has no one to ask
    const bare = await w.retarget({
      agent: {
        ...agentBlock([w.devTarget], chat.rid),
        answers: 'every-message',
        grants: { ...agentBlock([w.devTarget], chat.rid).grants, owner: undefined },
      },
    });
    expect(bare.status, JSON.stringify(bare.body)).toBeLessThan(300);
    await w.settleWarm();
    let none: Record<string, unknown> = {};
    await w.hear(
      () => chat.say(chat.bob, 'may we delete the old logs, please?'),
      async (_t, act, message) => {
        none = await act({
          action: 'ask_owner',
          case: await w.ownerCase(),
          thread: message().thread,
          question: 'May I delete the old logs?',
        });
      },
    );
    expect(code(none)).toBe('SUPPORT_OWNER_NOT_NAMED');
    expect(JSON.stringify(none)).toContain('names no owner');
  });
});

describe('debt 868356b3: a room’s open asks are read through an index', () => {
  it('finds a room’s open asks through the rid index, in a custom plan and in the generic plan a prepared statement settles on', async () => {
    // debt 868356b3: every message in an operations room or a DM runs this read; without migration
    // 0674's index it reads support_actions end to end. Sequential scans are priced out, so a plan
    // with no usable index falls back to some other index or the scan and names no rid index.
    const q = openAsksQuery(DM).toSQL();
    const client = (db as unknown as { $client: postgres.Sql }).$client;
    // EXPLAIN takes no bound parameter whose type its inner statement implies, so the statement is
    // prepared with its types and executed with its values as literals
    const types = q.params.map(() => 'text').join(', ');
    const args = (q.params as string[]).map((v) => `'${v.replaceAll("'", "''")}'`).join(', ');
    const plans = await client.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      await tx.unsafe(`PREPARE open_asks_plan(${types}) AS ${q.sql}`);
      const planned = async (mode: string) => {
        await tx.unsafe(`SET LOCAL plan_cache_mode = ${mode}`);
        return JSON.stringify(
          await tx.unsafe(`EXPLAIN (FORMAT JSON) EXECUTE open_asks_plan(${args})`),
        );
      };
      const custom = await planned('force_custom_plan');
      const generic = await planned('force_generic_plan');
      await tx`DEALLOCATE open_asks_plan`;
      return { custom, generic };
    });
    expect(plans.custom).toContain('"Index Name":"support_actions_output_rid_idx"');
    expect(plans.generic).toContain('"Index Name":"support_actions_output_rid_idx"');
  });
});

/** How many lines the bot has posted in all, for a before and after. */
function threadLinesNow(_thread: string): number {
  return chat.linesIn(chat.rid).length + chat.linesIn(chat.rid2).length;
}
