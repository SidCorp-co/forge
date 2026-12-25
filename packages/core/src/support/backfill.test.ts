// ISS-2231: a bound room the backfill cannot read records a visible failure, once, and is tried again.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
  history: null as unknown[] | null,
  inserted: [] as Record<string, unknown>[],
  asked: [] as { oldest: string; latest?: string }[],
  handled: [] as string[],
  recorded: new Set<string>(),
  knownIds: new Set<string>(),
  writtenAt: new Map<string, Date | undefined>(),
  serve: null as null | ((o: { oldest: string; latest?: string }) => unknown[]),
};
vi.mock('../db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({ where: () => ({ orderBy: () => ({ limit: async () => [] }) }) }),
      }),
    }),
  },
}));
vi.mock('../integrations/rocketchat/index.js', () => ({
  buildRoutes: async () => new Map([['G', { bindingId: 'b', shared: [] }]]),
  decideSkip: () => null,
  fetchRoomMessagesSince: async (
    _a: unknown,
    _r: string,
    o: { oldest: string; latest?: string },
  ) => {
    state.asked.push(o);
    return state.serve ? state.serve(o) : state.history;
  },
  resolveRoomShape: async () => 'group',
}));
vi.mock('./thread.js', () => ({
  roomAuth: async () => ({ auth: { userId: 'bot', serverUrl: 'x' }, namespace: 'n' }),
}));
vi.mock('./store.js', () => ({
  insertAction: async (a: Record<string, unknown>) => void state.inserted.push(a),
}));
vi.mock('./inbound.js', () => ({
  handleSupportMessage: async (i: { m: { id: string }; writtenAt?: Date }) => {
    state.handled.push(i.m.id);
    state.writtenAt.set(i.m.id, i.writtenAt);
  },
  UNHANDLED_TOOL: 'message_unhandled',
}));
vi.mock('./replay-store.js', () => ({
  recordedMessageIdsOn: async () => state.recorded,
  recordedInRoom: async (_r: string, ids: string[]) =>
    new Set(ids.filter((i) => state.knownIds.has(i))),
}));
vi.mock('./rooms.js', () => ({ roomIsBound: async () => true }));
vi.mock('../lib/logger.js', () => ({ logger: { error() {}, info() {}, warn() {} } }));

const { backfillRoom, resetBackfillForTest, BACKFILL_UNREADABLE } = await import('./backfill.js');
const room = { id: 'r1', rid: 'G', projectId: 'p', connectionId: 'c', bindingId: 'b' } as never;

beforeEach(() => {
  state.inserted.length = 0;
  state.asked.length = 0;
  state.handled.length = 0;
  state.writtenAt.clear();
  state.recorded = new Set();
  state.knownIds = new Set();
  state.serve = null;
  resetBackfillForTest();
});

describe('backfillRoom', () => {
  it('records an unreadable room as a refused message_unhandled row, once, and returns null to retry', async () => {
    state.history = null;
    expect(await backfillRoom(room)).toBeNull();
    expect(await backfillRoom(room)).toBeNull();
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0]).toMatchObject({
      kind: 'refused',
      tool: 'message_unhandled',
      output: { code: BACKFILL_UNREADABLE },
    });
  });
  it('says a read that found nothing found nothing', async () => {
    state.history = [];
    expect(await backfillRoom(room)).toBe(0);
    expect(state.inserted[0]).toMatchObject({
      kind: 'operation',
      tool: 'room_backfill',
      input: { read: 0, missed: 0 },
    });
  });
  it('reads from the start of the window and back through full pages, so a gap with newer messages after it is found (ISS-2231 c3)', async () => {
    const now = new Date('2026-12-25T03:00:00Z');
    const at = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
    const all = Array.from({ length: 203 }, (_, i) => ({
      id: `m${i}`,
      ts: at(5000 - i),
      isBot: false,
    }));
    state.serve = ({ oldest, latest }) =>
      all
        .filter((m) => m.ts > oldest && (!latest || m.ts < latest))
        .sort((a, b) => b.ts.localeCompare(a.ts))
        .slice(0, 200)
        .sort((a, b) => a.ts.localeCompare(b.ts));
    expect(await backfillRoom(room, now)).toBe(203);
    expect(state.handled).toContain('m0');
    expect(state.handled).toHaveLength(203);
    expect(state.asked[0]?.oldest).toBe(
      new Date(now.getTime() - 7 * 24 * 60 * 60_000).toISOString(),
    );
    expect(state.asked[1]?.latest).toBe(all[3]?.ts);
  });
  it('hands each replayed message on with the time its chat server gave it, not the replay time (ISS-2207 c6)', async () => {
    const now = new Date('2026-12-25T08:10:00Z');
    const ts = new Date(now.getTime() - 5 * 86_400_000).toISOString();
    state.history = [{ id: 'old', ts, userId: 'u1', isBot: false }];
    expect(await backfillRoom(room, now)).toBe(1);
    expect(state.writtenAt.get('old')?.toISOString()).toBe(ts);
  });
  it('settles a message Forge already holds that an unrecorded bot post answered in its thread, once, at the post time (ISS-2207 c6)', async () => {
    const now = new Date('2026-12-25T08:10:00Z');
    const day = (d: number, min = 0) =>
      new Date(now.getTime() - d * 86_400_000 + min * 60_000).toISOString();
    state.history = [
      { id: 'held', ts: day(2), tmid: 't1', userId: 'u1', isBot: false },
      { id: 'bot-late', ts: day(2, 5), tmid: 't1', userId: 'bot', isBot: true },
      { id: 'held-unanswered', ts: day(1), tmid: 't2', userId: 'u1', isBot: false },
    ];
    state.recorded = new Set(['held', 'held-unanswered']);
    expect(await backfillRoom(room, now)).toBe(0);
    const answered = state.inserted.filter((a) => a.tool === 'answered_elsewhere');
    expect(answered).toHaveLength(1);
    expect(answered[0]).toMatchObject({ thread: 't1', kind: 'routed', actorKind: 'core' });
    expect(new Date(String(answered[0]?.createdAt)).toISOString()).toBe(day(2, 5));
    // read again: the settle row is held, none is written twice
    state.inserted.length = 0;
    state.knownIds = new Set(['backfill-answered:bot-late']);
    resetBackfillForTest();
    await backfillRoom(room, now);
    expect(state.inserted.filter((a) => a.tool === 'answered_elsewhere')).toHaveLength(0);
  });
  it('does not hand on a five-day-old message the bot already answered in its thread, but does hand on an unanswered one (window-15 owed growth)', async () => {
    const now = new Date('2026-12-25T08:10:00Z');
    const day = (d: number, min = 0) =>
      new Date(now.getTime() - d * 86_400_000 + min * 60_000).toISOString();
    state.history = [
      { id: 'old-top', ts: day(5), userId: 'u1', isBot: false },
      { id: 'old-in-thread', ts: day(5, 1), tmid: 't1', userId: 'u1', isBot: false },
      { id: 'bot-reply', ts: day(5, 2), tmid: 't1', userId: 'bot', isBot: true },
      { id: 'top-answered', ts: day(4), userId: 'u1', isBot: false },
      { id: 'bot-to-top', ts: day(4, 1), tmid: 'top-answered', userId: 'bot', isBot: true },
      { id: 'lost-unanswered', ts: day(3), tmid: 't2', userId: 'u1', isBot: false },
    ];
    expect(await backfillRoom(room, now)).toBe(2);
    expect(state.handled.sort()).toEqual(['lost-unanswered', 'old-top']);
  });
});
