// ISS-2231: a bound room the backfill cannot read records a visible failure, once, and is tried again.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = { history: null as unknown[] | null, inserted: [] as Record<string, unknown>[] };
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
  buildRoutes: async () => new Map(),
  decideSkip: () => null,
  fetchRoomMessagesSince: async () => state.history,
  resolveRoomShape: async () => 'group',
}));
vi.mock('./thread.js', () => ({
  roomAuth: async () => ({ auth: { userId: 'bot', serverUrl: 'x' }, namespace: 'n' }),
}));
vi.mock('./store.js', () => ({
  insertAction: async (a: Record<string, unknown>) => void state.inserted.push(a),
}));
vi.mock('./inbound.js', () => ({
  handleSupportMessage: async () => {},
  UNHANDLED_TOOL: 'message_unhandled',
}));
vi.mock('./replay-store.js', () => ({ recordedMessageIdsOn: async () => new Set() }));
vi.mock('./rooms.js', () => ({ roomIsBound: async () => true }));
vi.mock('../lib/logger.js', () => ({ logger: { error() {}, info() {}, warn() {} } }));

const { backfillRoom, resetBackfillForTest, BACKFILL_UNREADABLE } = await import('./backfill.js');
const room = { id: 'r1', rid: 'G', projectId: 'p', connectionId: 'c', bindingId: 'b' } as never;

beforeEach(() => {
  state.inserted.length = 0;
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
});
