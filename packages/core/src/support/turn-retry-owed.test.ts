// @direct-test-of packages/core/src/support/turn-retry.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ notice: vi.fn(), inserted: [] as unknown[] }));
vi.mock('./last-resort.js', () => ({ tellRoomNotice: h.notice }));
vi.mock('./alarm-raised.js', () => ({ alarmedOf: async () => new Set<string>() }));
vi.mock('./delivery.js', () => ({
  dropWaitingBefore: async () => [],
  giveBackFailed: async () => [],
  toldFailedAnywhere: async () => new Set<string>(),
}));
vi.mock('./dispatch.js', () => ({ deliverWaiting: async () => undefined }));
vi.mock('./store.js', () => ({
  insertAction: async (row: unknown) => {
    h.inserted.push(row);
    return row;
  },
}));

const { recordUnanswered, tellUnanswered } = await import('./turn-retry.js');

const room = { id: 'r', rid: 'rid', projectId: 'p' } as never;
const row = (id: string, input: Record<string, unknown>) =>
  ({
    id,
    thread: `t-${id}`,
    conversationId: null,
    actorKind: 'member',
    createdAt: new Date(),
    input,
    output: null,
  }) as never;

// ISS-1717 ruling 1 (criterion 3): a message to another named agent or person is never owed, by any
// path that reads whether a session owes an answer.
describe('a message to someone else is owed by no path of the retry', () => {
  beforeEach(() => {
    h.notice.mockReset();
    h.notice.mockResolvedValue({ posted: true, messageId: 'm', conversationId: '' });
    h.inserted.length = 0;
  });

  it('is not told to the technical channel when its turn fails (rule: addressed-elsewhere-is-never-owed)', async () => {
    await tellUnanswered(
      room,
      [row('a', { text: '@jarvis can you check?', addressed: 'others' })],
      'x',
    );
    expect(h.notice).not.toHaveBeenCalled();
  });

  it('is told where it names the bot', async () => {
    await tellUnanswered(room, [row('b', { text: '@babo can you check?', addressed: 'you' })], 'x');
    expect(h.notice).toHaveBeenCalledOnce();
  });

  it('is not recorded unanswered when a turn completed with nothing said for it', async () => {
    const n = await recordUnanswered(room, [
      row('c', { text: '@jarvis ping', addressed: 'others' }),
      row('d', { text: 'ok?', addressed: 'you' }),
    ]);
    expect(n).toBe(1);
    expect(h.inserted).toHaveLength(1);
  });

  it('hands nothing back: a completed turn with no reply is recorded and left to the keeper', async () => {
    await recordUnanswered(room, [row('e', { text: 'hello?', addressed: 'you' })]);
    expect((h.inserted[0] as { tool: string }).tool).toBe('turn_unanswered');
    expect(h.inserted).toHaveLength(1);
  });
});
