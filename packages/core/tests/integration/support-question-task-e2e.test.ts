import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

// the chat room lane's agent, were it reached: the agenfold posts, unasked and in plain English
vi.mock('../../src/assistant/external-chat.js', () => ({
  runExternalChatTurn: async () => ({
    conversationId: null,
    reply: 'Room input is needed to unblock the run.',
    terminal: 'done',
    error: null,
    iterations: 1,
    toolCalls: [],
    progress: null,
    rounds: [],
  }),
}));

import { randomUUID } from 'node:crypto';
import { db } from '../../src/db/client.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { createTestIssue, rows } from '../helpers/factories.js';
import { AgentWorld, OWNER_ID } from '../helpers/support-agent-world.js';
import { carol, code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/question-task.ts
// @direct-test-of packages/core/src/support/kept-answers.ts
// @direct-test-of packages/core/src/support/owner-owed.ts
// @direct-test-of packages/core/src/support/prompt.ts
// @direct-test-of packages/core/src/support/owner-ask.ts
// @direct-test-of packages/core/src/support/owner-answer.ts
// @direct-test-of packages/core/src/support/screen.ts
// @direct-test-of packages/core/src/integrations/rocketchat/project-room.ts
//
// ISS-916: an owner's message answers a person-owed question he was shown, from any thread.
//
// ISS-873 (owner, agenfold 2026-11-02): a run's parked question in a project whose rooms a channel
// agent answers is never posted into a room by core. It is handed to the agent as a task in the
// agent's record; the agent answers it from the record (an approved image on linked feedback) and
// nothing is posted, or asks the owner once, in plain words with no code, in the project's technical
// channel alone (ISS-1246), his reply to its line there answering it. A code in a team room's post is
// refused unless it is a reply inside a member's own thread.

const w = new AgentWorld();
let chat: StandInRocketChat;
let seq = 8500;
let _drain: typeof import('../../src/assistant/chat-room/question-delivery.js').drainQuestionDeliveries;

/** A run parked on a new issue of the project, asking in words. */
async function parked(prompt: string): Promise<{ id: string; issueId: string }> {
  const issue = await createTestIssue(w.projectId, w.ownerId, ++seq, {
    status: 'in_progress',
    createdAt: new Date(),
  });
  const { askQuestion } = await import('../../src/questions/index.js');
  const id = randomUUID();
  await askQuestion({
    id,
    projectId: w.projectId,
    issueId: issue.id,
    askedBy: w.ownerId,
    prompt,
    blockerKind: 'human',
    answer: { shape: 'free_text', needed: 'the image to use' },
  } as Parameters<typeof askQuestion>[0]);
  return { id, issueId: issue.id };
}

const question = async (id: string) =>
  (
    await rows<{ status: string; steps: Record<string, unknown>[] }>(
      sql`SELECT status, steps FROM agent_questions WHERE id = ${id}::uuid`,
    )
  )[0];

/** Every line the bot posted outside a thread, in both groups. */
const topLevel = () =>
  [...chat.linesIn(chat.rid), ...chat.linesIn(chat.rid2)].filter((l) => !l.tmid);

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
  chat = w.stand;
  ({ drainQuestionDeliveries: _drain } = await import(
    '../../src/assistant/chat-room/question-delivery.js'
  ));
}, 120_000);

afterAll(() => w.stop());

describe('ISS-873: the owner is linked to their Forge account', () => {
  it('has the owner written in the owner room, linked to their Forge account', async () => {
    // the owner has written in the owner's room, and is linked to their Forge account
    await w.hear(() => chat.say(chat.alice, 'Chào cả nhà'));
    await db.execute(sql`
      INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
      VALUES ('rocketchat', ${namespaceFromServerUrl(chat.serverUrl)}, ${OWNER_ID}, ${w.ownerId}, 'channel_email_match')`);
    const [linked] = await rows<{ user_id: string }>(
      sql`SELECT user_id FROM assistant_speaker_links WHERE external_id = ${OWNER_ID}`,
    );
    expect(linked?.user_id).toBe(w.ownerId);
  });
});

describe('ISS-873: a team room shows a code only in a reply inside a member own thread', () => {
  it('lets a reply in the asker thread carry a code, and refuses an announcement holding one', async () => {
    const outs: Record<string, unknown>[] = [];
    await w.hear(
      () => chat.say(carol, 'Which issue holds the mail fix, with its key?'),
      async (_t, act, message) => {
        outs.push(
          await act({ action: 'reply', thread: message().thread, text: `It is ${w.issueKey}.` }),
        );
        outs.push(
          await act({ action: 'announce', rid: chat.rid, text: `${w.issueKey} shipped today.` }),
        );
      },
    );
    expect(outs[0]?.isError, JSON.stringify(outs[0])).toBe(false);
    expect(code(outs[1])).toBe('SUPPORT_INTERNAL_CODE');
    expect(JSON.stringify(outs[1])).toContain('top level');
    expect(topLevel().some((l) => l.text.includes(w.issueKey))).toBe(false);
  });
});

describe('ISS-916: an owner’s answer reaches a question he owes, wherever he writes it', () => {
  /** The `question.answered` events written for a question: what wakes the master who asked. */
  const answeredEvents = async (id: string) =>
    (
      await rows<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM pipeline_outbox
         WHERE type = 'question.answered' AND payload ->> 'questionId' = ${id}`)
    )[0]?.n ?? 0;
  const owedNote = (turn: { messages: { from: unknown; text: string }[] }) =>
    turn.messages.find((m) => m.from === 'forge' && m.text.includes('the owner owes'))?.text ?? '';

  it('answers nothing with anyone else’s message, and shows them no owed questions', async () => {
    const { id } = await parked('May the nightly import run at noon?');
    let note = 'unset';
    let refused: Record<string, unknown> = {};
    await w.hear(
      () => chat.say(chat.bob, 'yes, run it at noon'),
      async (turn, act, message) => {
        note = owedNote(turn);
        refused = await act({
          action: 'answer_question',
          thread: message().thread,
          forgeQuestion: id,
          message: message().message ?? '',
        });
      },
    );
    expect(note).toBe('');
    expect(code(refused), JSON.stringify(refused)).toBe('SUPPORT_ANSWER_NOT_THE_OWNER');
    expect((await question(id))?.status).toBe('open');
    expect(await answeredEvents(id)).toBe(0);
  });

  it('refuses a question that is no person’s, or one named with no message of his', async () => {
    const outs: Record<string, unknown>[] = [];
    await w.hear(
      () => chat.say(chat.alice, 'ok'),
      async (_turn, act, message) => {
        const m = message();
        outs.push(
          await act({
            action: 'answer_question',
            thread: m.thread,
            forgeQuestion: randomUUID(),
            message: m.message ?? '',
          }),
        );
        outs.push(
          await act({ action: 'answer_question', thread: m.thread, forgeQuestion: randomUUID() }),
        );
      },
    );
    expect(code(outs[0])).toBe('SUPPORT_OWNER_QUESTION_UNKNOWN');
    expect(code(outs[1])).toBe('SUPPORT_ANSWER_SOURCE');
  });

  // FB-606 (agenfold, 2026-11-10): the owner's "change" on a choice whose option is answered in words
  it('records an option that takes words with the words, from his message or the call', async () => {
    const { askQuestion } = await import('../../src/questions/index.js');
    const choice = async (prompt: string) => {
      const issue = await createTestIssue(w.projectId, w.ownerId, ++seq, {
        status: 'in_progress',
        createdAt: new Date(),
      });
      const id = randomUUID();
      const opt = (oid: string, label: string, takesText?: boolean) => ({
        id: oid,
        label,
        authority: 'writer',
        bindsTo: 'project',
        executedBy: 'human',
        ...(takesText ? { takesText } : {}),
      });
      await askQuestion({
        id,
        projectId: w.projectId,
        issueId: issue.id,
        askedBy: w.ownerId,
        prompt,
        blockerKind: 'human',
        answer: {
          shape: 'choice',
          options: [opt('approve', 'Approve them all'), opt('change', 'Change some', true)],
          recommendedOptionId: 'approve',
        },
      } as Parameters<typeof askQuestion>[0]);
      return id;
    };
    const fromMessage = await choice('Are the six screen groups right?');
    const fromCall = await choice('Are the four report groups right?');
    const outs: Record<string, unknown>[] = [];
    await w.hear(
      () => chat.say(chat.alice, 'Gộp nhóm 2 và 3, bỏ nhóm 6'),
      async (_turn, act, message) => {
        const m = message();
        for (const [id, answer] of [
          [fromMessage, undefined],
          [fromCall, 'Merge groups 2 and 3, drop group 6'],
        ] as const) {
          outs.push(
            await act({
              action: 'answer_question',
              thread: m.thread,
              forgeQuestion: id,
              message: m.message ?? '',
              option: 'change',
              ...(answer ? { answer } : {}),
            }),
          );
        }
      },
    );
    expect(
      outs.map((o) => o.isError),
      JSON.stringify(outs),
    ).toEqual([false, false]);
    expect((await question(fromMessage))?.steps.at(-1)).toMatchObject({
      chosenOptionId: 'change',
      chosenText: 'Gộp nhóm 2 và 3, bỏ nhóm 6',
    });
    expect((await question(fromCall))?.steps.at(-1)).toMatchObject({
      chosenOptionId: 'change',
      chosenText: 'Merge groups 2 and 3, drop group 6',
    });
  });
});
