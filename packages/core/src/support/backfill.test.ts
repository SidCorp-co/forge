// ISS-2231: a bound room the backfill cannot read records a visible failure, once, and is tried again.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
  history: null as unknown[] | null,
  inserted: [] as Record<string, unknown>[],
  asked: [] as { oldest: string; latest?: string }[],
  handled: [] as string[],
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
  handleSupportMessage: async (i: { m: { id: string } }) => void state.handled.push(i.m.id),
  UNHANDLED_TOOL: 'message_unhandled',
}));
vi.mock('./replay-store.js', () => ({ recordedMessageIdsOn: async () => new Set() }));
vi.mock('./rooms.js', () => ({ roomIsBound: async () => true }));
vi.mock('../lib/logger.js', () => ({ logger: { error() {}, info() {}, warn() {} } }));

const { backfillRoom, resetBackfillForTest, BACKFILL_UNREADABLE } = await import('./backfill.js');
const room = { id: 'r1', rid: 'G', projectId: 'p', connectionId: 'c', bindingId: 'b' } as never;

beforeEach(() => {
  state.inserted.length = 0;
  state.asked.length = 0;
  state.handled.length = 0;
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
    // 203 messages in the window: the lost one (m0) is the OLDEST, 202 newer ones sit after it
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
    // red before: it asked for the newest message held onward and never looked back at m0
    expect(state.handled).toContain('m0');
    expect(state.handled).toHaveLength(203);
    expect(state.asked[0]?.oldest).toBe(
      new Date(now.getTime() - 7 * 24 * 60 * 60_000).toISOString(),
    );
    expect(state.asked[1]?.latest).toBe(all[3]?.ts);
  });
});
