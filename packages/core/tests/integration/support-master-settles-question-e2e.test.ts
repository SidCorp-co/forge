import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { postAsMaster } from '../../src/support/master-post.js';
import { settleQuestion } from '../../src/support/question-settle.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { rows } from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let epod = '';
let epodRoom = '';
const THREAD_EPOD = 'EPODthread0000001';
const MIN = 60_000;
const now = Date.now();
let seq = 0;

const slugOf = async (id: string) =>
  String(
    (await rows<{ slug: string }>(sql`SELECT slug FROM projects WHERE id = ${id}::uuid`))[0]?.slug,
  );

async function bindOps(projectId: string, rid: string): Promise<string> {
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: {
      serverUrl: chat.serverUrl,
      role: {
        name: 'babo',
        persona: 'You are Babo. You coordinate Forge and delivery for the team.',
        grants: ['read'],
      },
    },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId,
        role: 'service',
        target: { provider: 'rocketchat', rids: [rid], operations: { scope: 'forge' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  await settleOutbox();
  const connection = String((rc.body.connection as { id: string }).id);
  const [b] = await rows<{ id: string }>(
    sql`SELECT id FROM integration_bindings WHERE connection_id = ${connection}::uuid`,
  );
  return String(b?.id);
}

async function record(projectId: string, bindingId: string, threads: Record<string, string>) {
  const path = `/api/projects/${projectId}/bindings/${bindingId}`;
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

async function message(o: {
  roomId: string;
  projectId: string;
  thread: string;
  text: string;
  voiced: string[];
  min: number;
  placeOn?: string[];
}): Promise<string> {
  seq += 1;
  const [row] = await rows<{ id: string }>(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
    VALUES (${o.roomId}::uuid, ${o.projectId}::uuid, ${o.thread}, 'message_in', 'member', 'u-owner', 'owner',
            ${JSON.stringify({ text: o.text })}::jsonb,
            ${JSON.stringify({ voiced: { projects: o.voiced, basis: 'placed' }, receiver: { state: 'placed', attempt: 1 } })}::jsonb,
            ${`ext-${seq}`}, ${new Date(now - o.min * MIN).toISOString()}::timestamptz, ${new Date(now - o.min * MIN).toISOString()}::timestamptz)
    RETURNING id`);
  const id = String(row?.id);
  await placeMessage(id, o.placeOn ?? o.voiced, { kind: 'wait', state: 'open' });
  return id;
}

import { randomUUID } from 'node:crypto';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';

// @direct-test-of packages/core/src/support/question-settle.ts
// @direct-test-of packages/core/src/support/master-post.ts
//
// ISS-2229: the owner answered in chat what was also parked as a Forge question; a master's post naming the question
// and the owner's message settles it, as the owner, once.

const OPTIONS = [
  { id: 'ship', label: 'Ship it' },
  { id: 'hold', label: 'Hold' },
];

async function parked(prompt: string, choice: boolean): Promise<string> {
  const { askQuestion } = await import('../../src/questions/index.js');
  const id = randomUUID();
  await askQuestion({
    id,
    projectId: epod,
    askedBy: w.ownerId,
    prompt,
    blockerKind: 'human',
    answer: choice
      ? { shape: 'choice', options: OPTIONS, recommendedOptionId: 'ship' }
      : { shape: 'free_text', needed: 'the owner’s call' },
  } as Parameters<typeof askQuestion>[0]);
  return id;
}

const status = async (id: string) =>
  String(
    (
      await rows<{ status: string }>(sql`SELECT status FROM agent_questions WHERE id = ${id}::uuid`)
    )[0]?.status,
  );

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  epod = w.projectId;
  const binding = await bindOps(epod, chat.rid3);
  await record(epod, binding, { [await slugOf(epod)]: THREAD_EPOD });
  [{ id: epodRoom } = { id: '' }] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid3} AND project_id = ${epod}::uuid`,
  );
  // the owner's chat account is a Forge account
  await db.execute(sql`INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
    VALUES ('rocketchat', ${namespaceFromServerUrl(chat.serverUrl)}, 'u-owner', ${w.ownerId}::uuid, 'channel_email_match')`);
}, 240_000);

afterAll(() => w.stop());

const actor = () => ({ userId: w.ownerId, projectId: epod });

describe('ISS-2229: a post naming the question settles it', () => {
  it('a free-text question is answered by the owner’s message, as the owner; naming it again changes nothing', async () => {
    const q = await parked('Cho 0.54.0 lên chứ?', false);
    const m = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: THREAD_EPOD,
      text: 'Ok lên đi',
      voiced: [epod],
      min: 5,
    });
    expect(await status(q)).toBe('open');
    const first = await settleQuestion(epod, [m], { question: q });
    expect(first.ok, JSON.stringify(first)).toBe(true);
    // red before: no door settled a question from a message a post named; it stayed open and the venue sweep re-posted it
    expect(await status(q)).toBe('answered');
    const [step] = await rows<{ steps: unknown }>(
      sql`SELECT steps FROM agent_questions WHERE id = ${q}::uuid`,
    );
    expect(JSON.stringify(step?.steps)).toContain('Ok lên đi');
    const again = await settleQuestion(epod, [m], { question: q });
    expect(again.ok && again.value.settled).toBe('already');
  });

  it('a choice needs its option named, by name; with it the question settles', async () => {
    const q = await parked('Chọn đường nào?', true);
    const m = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: THREAD_EPOD,
      text: 'ship đi',
      voiced: [epod],
      min: 4,
    });
    const refused = await settleQuestion(epod, [m], { question: q });
    expect(JSON.stringify(refused)).toContain('SUPPORT_SETTLES_OPTION_REQUIRED');
    expect(await status(q)).toBe('open');
    const ok = await settleQuestion(epod, [m], { question: q, option: 'ship' });
    expect(ok.ok, JSON.stringify(ok)).toBe(true);
    expect(await status(q)).toBe('answered');
  });

  it('refuses by name: no message cited, a question of no project of this master, nothing posted', async () => {
    const q = await parked('Thêm một câu hỏi', false);
    const noMsg = await postAsMaster(actor(), {
      thread: THREAD_EPOD,
      text: 'Không dẫn tin nhắn.',
      settles: { question: q },
    } as never);
    expect(JSON.stringify(noMsg)).toContain('SUPPORT_SETTLES_NEEDS_ANSWERS');
    const m = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: THREAD_EPOD,
      text: 'ok',
      voiced: [epod],
      min: 3,
    });
    const unknown = await postAsMaster(actor(), {
      thread: THREAD_EPOD,
      text: 'Câu hỏi lạ.',
      answers: [m],
      settles: { question: randomUUID() },
    } as never);
    expect(JSON.stringify(unknown)).toContain('SUPPORT_SETTLES_QUESTION_UNKNOWN');
    expect(await status(q)).toBe('open');
  });
});
