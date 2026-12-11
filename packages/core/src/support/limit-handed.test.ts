// @direct-test-of packages/core/src/support/limit-handed.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  handed: new Set<string>(),
  inserted: [] as { tool?: string; thread: string; output?: { messages: string[] } }[],
  events: [] as { thread: string; kind: string; actorKind: string; input: { note: string } }[],
}));
vi.mock('./limit-handed-read.js', () => ({
  LIMIT_HANDED_TOOL: 'usage_limit_handed',
  limitHandedOf: async (_r: string, ids: string[]) => new Set(ids.filter((i) => h.handed.has(i))),
}));
vi.mock('./case-events.js', () => ({
  recordCaseEvent: async (e: (typeof h.events)[number]) => {
    h.events.push(e);
    return e;
  },
}));
vi.mock('./store.js', () => ({
  insertAction: async (row: (typeof h.inserted)[number]) => {
    h.inserted.push(row);
    for (const id of row.output?.messages ?? []) h.handed.add(id);
    return row;
  },
}));
vi.mock('./delivery.js', () => ({
  dropWaitingBefore: async () => [],
  giveBackFailed: async () => [],
  toldFailedAnywhere: async () => new Set<string>(),
}));
vi.mock('./last-resort.js', () => ({ tellRoomNotice: async () => null }));
vi.mock('./dispatch.js', () => ({ deliverWaiting: async () => undefined }));
vi.mock('./shared-group.js', () => ({ threadHeldByAnother: async () => false }));

const { handLimitToBot } = await import('./limit-handed.js');

const room = { id: 'r', rid: 'rid', projectId: 'p' } as never;
const msg = (id: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    thread: `t-${id}`,
    conversationId: null,
    actorKind: 'member',
    createdAt: new Date(),
    input: { text: '@babo hi', addressed: 'you' },
    output: null,
    ...over,
  }) as never;

describe('a usage limit with no model to answer is handed to the room bot (ISS-1766)', () => {
  beforeEach(() => {
    h.handed.clear();
    h.inserted.length = 0;
    h.events.length = 0;
  });

  it('hands the asker thread a fact for the bot, and posts no room line', async () => {
    expect(await handLimitToBot(room, [msg('a')])).toBe(1);
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({ thread: 't-a', kind: 'message_in', actorKind: 'core' });
    expect(h.events[0]?.input.note).toContain('in your own words');
    expect(h.inserted[0]?.tool).toBe('usage_limit_handed');
  });

  it('hands once per message: a second failure of the same turn hands nothing', async () => {
    await handLimitToBot(room, [msg('a'), msg('b')]);
    expect(await handLimitToBot(room, [msg('a'), msg('b')])).toBe(0);
    expect(h.events).toHaveLength(2);
  });

  it('never hands again for its own fact, nor for a message to someone else', async () => {
    const fact = msg('f', { actorKind: 'core', input: { note: 'x', tell: 'core' } });
    const other = msg('o', { input: { text: '@jarvis hi', addressed: 'others' } });
    expect(await handLimitToBot(room, [fact, other])).toBe(0);
  });
});
