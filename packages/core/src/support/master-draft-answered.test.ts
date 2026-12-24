// ISS-2129 criterion 4: the draft check reads the thread for what the addressed person already answered, whatever
// @direct-test-of packages/core/src/support/master-draft-answered.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rows: vi.fn() }));
vi.mock('../db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({ innerJoin: () => ({ where: () => ({ orderBy: async () => m.rows() }) }) }),
    }),
  },
}));
vi.mock('./master-post.js', () => ({ TOOL: 'master_post' }));
vi.mock('./master-voice-asked.js', () => ({ ASKED_TOOL: 'master_asked' }));
vi.mock('./master-voice-asked-person.js', () => ({
  mentionedMemberIn: async () => null,
  roomOwnerLabel: async () => 'Owner',
}));
vi.mock('../issues/record-events/decision-read.js', () => ({
  reasonedDecisionsOn: async () => [],
}));
vi.mock('./room-decision-search.js', () => ({
  findRoomDecisions: async () => ({ ok: true, value: { about: '', decisions: [] } }),
}));

import { answeredInThread, foundNote, SHOWN } from './master-draft-answered.js';

const at = (min: number) => new Date(Date.UTC(2026, 11, 23, 16, 0) + min * 60_000);
const post = {
  id: 'p1',
  roomId: 'r',
  kind: 'routed',
  actorKind: 'core',
  tool: 'master_post',
  label: null,
  input: { text: 'ask' },
  at: at(0),
};
const owner = (id: string, min: number, text: string) => ({
  id,
  roomId: 'r',
  kind: 'message_in',
  actorKind: 'member',
  tool: null,
  label: 'Owner',
  input: { text },
  at: at(min),
});

beforeEach(() => vi.clearAllMocks());

describe('the draft check reads the thread for an answer already given (ISS-2129 c4)', () => {
  it('red first: a re-ask in a plain sentence, no question mark, is shown the owner answer with its message id', async () => {
    m.rows.mockResolvedValue([post, owner('ch3OxIJYbMShHz5FP', 59, 'Mai will create it')]);
    const out = await answeredInThread(
      'R',
      'T',
      'I need to know whether to create the account for the customer, tell me when you can.',
    );
    expect(out.map((a) => a.messageId)).toEqual(['ch3OxIJYbMShHz5FP']);
    expect(foundNote(out, [])).toContain('ch3OxIJYbMShHz5FP');
  });

  it('red first: his answer stays in view after more than ten later messages of his', async () => {
    const later = Array.from({ length: 25 }, (_, i) => owner(`late${i}`, 100 + i, `other ${i}`));
    m.rows.mockResolvedValue([post, owner('the-answer', 59, 'Mai will create it'), ...later]);
    const out = await answeredInThread('R', 'T', 'Do you want me to create it now?');
    expect(out.map((a) => a.messageId)).toContain('the-answer');
    expect(out.length).toBeLessThanOrEqual(SHOWN);
  });

  it('red first (c4): the matching answer is first with its id, among at most five messages, and a plain status draft shows none', async () => {
    const around = Array.from({ length: 20 }, (_, i) => owner(`m${i}`, 10 + i, `note ${i}`));
    m.rows.mockResolvedValue([post, ...around, owner('the-answer', 59, 'Mai will create it')]);
    const asked = await answeredInThread('R', 'T', 'Should we create the account today?');
    expect(asked[0]?.messageId).toBe('the-answer');
    expect(asked.length).toBeLessThanOrEqual(5);
    expect(await answeredInThread('R', 'T', 'The account was created and the import ran.')).toEqual(
      [],
    );
  });

  it('negative: a thread where the master never posted reports nothing', async () => {
    m.rows.mockResolvedValue([owner('x', 5, 'hi')]);
    expect(await answeredInThread('R', 'T', 'Done.')).toEqual([]);
  });

  it('boundary: a note on a plain report says it needs none of this, and a list at the cap says it is the latest', () => {
    const many = Array.from({ length: SHOWN }, (_, i) => ({
      messageId: `m${i}`,
      by: 'Owner',
      at: 'x',
      text: 't',
    }));
    expect(foundNote(many, [])).toContain(`the latest ${SHOWN} are shown`);
    expect(foundNote(many, [])).toContain('needs none of this');
  });
});
