// ISS-2229: the receiver's placement of a member's message IS the answer to the open Forge questions
// it names: one `place` through support.tree places it and settles each question by that message, so a
// reply like "Ok go ahead" is never left beside a question that stays open and is asked again.
// @direct-test-of packages/core/src/support/tree-act.ts
import { describe, expect, it, vi } from 'vitest';

const MESSAGE = '5b8e3d10-4c72-4f9a-b1e6-7a2d9c0f3e44';
const QUESTION = '0f6a9c1e-2b7d-4c1e-9a3f-2d8e4b6c7a10';
const h = vi.hoisted(() => ({
  placed: [] as unknown[],
  answered: [] as Array<Record<string, unknown>>,
  refuse: false,
}));

vi.mock('../db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ externalId: 'chat-msg-1' }] }) }),
    }),
  },
}));
vi.mock('./outcome.js', async (orig) => ({
  ...(await orig<typeof import('./outcome.js')>()),
  knownThread: async () => 'conv-1',
}));
vi.mock('./tree-message-ref.js', () => ({
  withTranscriptIds: async (_c: string, payload: unknown) => ({ ok: true, payload }),
}));
vi.mock('../conversations/index.js', async (orig) => ({
  ...(await orig<typeof import('../conversations/index.js')>()),
  placeMessage: async (_by: string, _c: string, req: unknown) => {
    h.placed.push(req);
    return { ok: true, value: { message: MESSAGE, revision: 1, already: false, placed: [] } };
  },
}));
vi.mock('./question-task.js', () => ({
  answerHandedQuestion: async (_room: unknown, input: Record<string, unknown>) => {
    h.answered.push(input);
    return h.refuse
      ? {
          ok: false,
          refusals: [{ code: 'SUPPORT_ANSWER_NOT_THE_OWNER', path: '/message', detail: 'x' }],
        }
      : { ok: true, value: { recorded: true } };
  },
}));

const { treeAct } = await import('./tree-act.js');
const room = { id: 'room-1', principalUserId: 'u1' } as never;
const place = (payload: Record<string, unknown>) =>
  treeAct(room, { action: 'tree', thread: 't-1', door: 'place', payload } as never);
const acts = [{ act: 'open', kind: 'decision', statement: 'The owner told the master to go on' }];

describe('placing a message as the answer settles the open question it names', () => {
  it('places once and records the message as the answer, by the chat id the transcript holds', async () => {
    h.placed.length = 0;
    h.answered.length = 0;
    const out = await place({
      message: MESSAGE,
      acts,
      answers: [{ question: QUESTION, option: 'yes' }],
    });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(h.placed).toHaveLength(1);
    expect(h.placed[0]).not.toHaveProperty('answers');
    expect(h.answered).toEqual([
      { thread: 't-1', forgeQuestion: QUESTION, message: 'chat-msg-1', option: 'yes' },
    ]);
    expect(out.ok && out.value).toMatchObject({ answered: [QUESTION] });
  });

  it('a placement naming no question settles none', async () => {
    h.answered.length = 0;
    const out = await place({ message: MESSAGE, acts });
    expect(out.ok).toBe(true);
    expect(h.answered).toEqual([]);
  });

  it('a refused answer is refused by name and the placement stands to be re-sent', async () => {
    h.placed.length = 0;
    h.refuse = true;
    const out = await place({ message: MESSAGE, acts, answers: [{ question: QUESTION }] });
    h.refuse = false;
    expect(out.ok).toBe(false);
    expect(!out.ok && out.refusals[0]?.code).toBe('SUPPORT_ANSWER_NOT_THE_OWNER');
    expect(h.placed).toHaveLength(1);
  });

  it('an `answers` entry that names no question is refused, not skipped', async () => {
    const out = await place({ message: MESSAGE, acts, answers: [{ option: 'yes' }] });
    expect(out.ok).toBe(false);
  });
});
