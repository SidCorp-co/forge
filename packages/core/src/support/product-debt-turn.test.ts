// @direct-test-of packages/core/src/support/dispatch.ts
// ISS-1544 (REQ-115 BC-2): the step that puts the product debt note into the turn the room agent is
// handed, which the note's own tests do not reach. Planted: without the step the turn goes out with no
// note and this goes red naming the line.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent: string[] = [];
const debtNote = vi.fn();
const cold = { value: true };

vi.mock('../lib/logger.js', () => ({ logger: { warn() {}, info() {}, error() {}, debug() {} } }));
vi.mock('../agent-sessions/index.js', () => ({
  checkoutMovedFrom: () => null,
  dispatchChatTurn: async (a: { message: string }) => void sent.push(a.message),
  fencedSessionCredential: async () => 'token',
  pushProjectNow: async () => {},
  sessionRowById: async () => null,
  turnCredentialChatDevice: async () => ({}),
}));
vi.mock('../integrations/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forgeReads: () => ({ projectsByIds: async () => [{ id: 'p1', slug: 'p', name: 'P' }] }),
}));
vi.mock('../lib/device-pool.js', () => ({ resolveSessionRepoPathForDevice: async () => null }));
vi.mock('./brief-told.js', () => ({
  coldBrief: async () => 'BRIEF',
  briefNews: async () => null,
}));
vi.mock('./channel-read.js', () => ({ channelNews: async () => null }));
vi.mock('./dated-reads.js', () => ({ earlierReadNote: async () => null }));
vi.mock('./kept-cases.js', () => ({ keptCasesNote: async () => null }));
vi.mock('./post-budget.js', () => ({ postingNoteOf: async () => null }));
vi.mock('./product-debt-note.js', () => ({ productDebtNote: (...a: unknown[]) => debtNote(...a) }));
vi.mock('./prompt.js', () => ({
  coldThreads: async () => 'THREADS',
  roomMessages: async () => '',
}));
vi.mock('./reply-audit/lessons-news.js', () => ({ roomLessonsNews: async () => null }));
vi.mock('./room-reaches.js', () => ({ noteTurnCarried: () => {} }));
vi.mock('./session-turns.js', () => ({ openSessionTurn: async () => 't1' }));
vi.mock('./grants.js', () => ({
  grantsOf: () => ({ abilities: [] }),
  supportConfigOf: async () => ({}),
}));
vi.mock('./store.js', () => ({
  insertAction: async () => {},
  roomById: async () => null,
  roomsOfSession: async () => [],
}));

const { handTurn } = await import('./dispatch.js');

const turn = () => sent[0] ?? '';

const room = { id: 'r1', rid: 'R1', kind: 'group', projectId: 'p1', sessionId: 's1' } as never;
const client = { deviceId: 'd1', migrated: false } as never;
const resumable = { id: 's1', claudeSessionId: 'c1', metadata: null } as never;
const fresh = { id: 's1', claudeSessionId: null, metadata: null } as never;

beforeEach(() => {
  sent.length = 0;
  debtNote.mockReset();
  cold.value = true;
});

describe('the turn carries the product debt note', () => {
  it('a cold turn puts the note after the brief and before the threads', async () => {
    debtNote.mockResolvedValue('DEBT NOTE');
    await handTurn(room, fresh, client, { messages: 'hello' });
    expect(turn()).toContain('DEBT NOTE');
    expect(turn().indexOf('BRIEF')).toBeLessThan(turn().indexOf('DEBT NOTE'));
    expect(turn().indexOf('DEBT NOTE')).toBeLessThan(turn().indexOf('THREADS'));
  });

  it('a resident turn carries the note ahead of the new messages', async () => {
    debtNote.mockResolvedValue('DEBT NOTE');
    await handTurn(room, resumable, client, { messages: 'hello' });
    expect(turn()).toContain('DEBT NOTE');
    expect(turn().indexOf('DEBT NOTE')).toBeLessThan(turn().indexOf('New messages:'));
  });

  it('hands no note when none is owed, and none to a warm-up', async () => {
    debtNote.mockResolvedValue(null);
    await handTurn(room, resumable, client, { messages: 'hello' });
    expect(turn()).not.toContain('DEBT NOTE');
    debtNote.mockResolvedValue('DEBT NOTE');
    sent.length = 0;
    await handTurn(room, resumable, client, { warmUp: 'warm' });
    expect(debtNote).toHaveBeenCalledTimes(1);
    expect(turn()).not.toContain('DEBT NOTE');
  });
});
