// ISS-2231: a bound room the backfill cannot read records a visible failure, once, and is tried again.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
  history: null as unknown[] | null,
  inserted: [] as Record<string, unknown>[],
  asked: [] as { oldest: string; latest?: string }[],
  handled: [] as string[],
  late: new Set<string>(),
  cased: [] as Record<string, unknown>[],
  recorded: new Set<string>(),
  knownIds: new Set<string>(),
  posted: new Set<string>(),
  results: new Map<string, Date>(),
  writtenAt: new Map<string, Date | undefined>(),
  unread: [] as unknown[],
  serve: null as null | ((o: { oldest: string; latest?: string }) => unknown[]),
};
vi.mock('./room-unread.js', () => ({
  noteReadRoom: () => {},
  noteUnreadRoom: async (_r: unknown, f: unknown) => void state.unread.push(f),
}));
vi.mock('../integrations/rocketchat/index.js', () => ({
  buildRoutes: async () => new Map([['G', { bindingId: 'b', shared: [] }]]),
  decideSkip: (m: { userId?: string }, bot: string) => (m.userId === bot ? 'own-message' : null),
  isHistoryFailure: (r: { failed?: boolean }) => r.failed === true,
  fetchRoomMessagesSince: async (
    _a: unknown,
    _r: string,
    o: { oldest: string; latest?: string },
  ) => {
    state.asked.push(o);
    if (state.serve) return state.serve(o);
    return (
      state.history ?? {
        failed: true,
        kind: 'not-in-room',
        refusals: [{ status: 400, errorType: 'error-room-not-found' }],
      }
    );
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
  handleSupportMessage: async (i: { m: { id: string }; writtenAt?: Date; context?: true }) => {
    state.handled.push(i.m.id);
    state.writtenAt.set(i.m.id, i.writtenAt);
    if (i.context) state.late.add(i.m.id);
  },
  UNHANDLED_TOOL: 'message_unhandled',
}));
vi.mock('./replay-store.js', () => ({
  recordedMessageIdsOn: async () => state.recorded,
  recordedResultsOn: async () => state.results,
  recordedInRoom: async (_r: string, ids: string[]) =>
    new Set(ids.filter((i) => state.knownIds.has(i))),
  recordedPostsOn: async (_r: string, ids: string[]) =>
    new Set(ids.filter((i) => state.posted.has(i))),
}));
vi.mock('./case-events.js', () => ({
  recordCaseEvent: async (a: Record<string, unknown>) => void state.cased.push(a),
}));
vi.mock('../lib/logger.js', () => ({ logger: { error() {}, info() {}, warn() {} } }));

const { backfillRoom, resetBackfillForTest, BACKFILL_UNREADABLE } = await import('./backfill.js');
const { refusedByChat } = await import('./backfill-failure.js');
const room = { id: 'r1', rid: 'G', projectId: 'p', connectionId: 'c', bindingId: 'b' } as never;

beforeEach(() => {
  state.inserted.length = 0;
  state.asked.length = 0;
  state.handled.length = 0;
  state.writtenAt.clear();
  state.late.clear();
  state.cased.length = 0;
  state.unread.length = 0;
  state.recorded = new Set();
  state.knownIds = new Set();
  state.posted = new Set();
  state.results = new Map();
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
      output: {
        code: BACKFILL_UNREADABLE,
        answered: expect.stringContaining('error-room-not-found'),
      },
    });
    expect(state.unread).toHaveLength(2);
  });
  it('tells a down server, a missing room and a refused account apart, with who puts each right (ISS-2283 c97)', () => {
    const notFound = { status: 400, errorType: 'error-room-not-found' };
    expect(refusedByChat([{ status: 401 }, notFound]).answered).toContain(
      'refused the bot account',
    );
    expect(refusedByChat([notFound, { status: null }]).answered).toContain('down or unreachable');
    expect(refusedByChat([{ status: 503 }]).answered).toContain('HTTP 503');
    const gone = refusedByChat([notFound, notFound]);
    expect(gone.answered).toContain('no such room');
    expect(gone.putRight).toContain('project admin');
    expect(refusedByChat([{ status: 429 }]).answered).toContain('HTTP 429');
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
  it('keeps a message the bot already answered in its thread as answered context, and hands on an unanswered one (window-15 owed growth, ISS-2231 c1)', async () => {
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
    expect(await backfillRoom(room, now)).toBe(4);
    expect(state.handled.sort()).toEqual([
      'lost-unanswered',
      'old-in-thread',
      'old-top',
      'top-answered',
    ]);
    expect(state.late.has('old-in-thread') && state.late.has('top-answered')).toBe(true);
    expect((state.cased[0] as { input: { late: string[] } }).input.late.sort()).toEqual([
      'lost-unanswered',
      'old-top',
    ]);
    const settled = state.inserted.filter((a) => a.tool === 'answered_elsewhere');
    expect(settled.map((a) => a.thread).sort()).toEqual(['t1', 'top-answered']);
  });
  it('stores a message missed while down that an unrelated bot post followed in its thread, as answered, and says so (ISS-2231 c1 planted)', async () => {
    const now = new Date('2026-12-25T08:10:00Z');
    const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
    state.history = [
      { id: 'person-asks', ts: ago(90), tmid: 't5', userId: 'u1', isBot: false },
      { id: 'bot-report', ts: ago(60), tmid: 't5', userId: 'bot', isBot: true },
    ];
    expect(await backfillRoom(room, now)).toBe(1);
    expect(state.handled).toEqual(['person-asks']);
    expect(state.late.has('person-asks')).toBe(true);
    expect(state.inserted.find((a) => a.tool === 'answered_elsewhere')).toMatchObject({
      thread: 't5',
      input: { backfill: true, post: 'bot-report' },
    });
    expect(state.inserted.find((a) => a.tool === 'room_backfill')).toMatchObject({
      input: { missed: 1, answered: 1 },
    });
    expect(state.cased).toHaveLength(0);
  });
});

describe('a message older than a day the restart found is gathered, never answered as new (ISS-2207 c7)', () => {
  const now = new Date('2026-12-25T08:10:00Z');
  const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  it('a five-day-old unanswered message yields one gathering for the room and no turn of its own', async () => {
    state.history = [
      { id: 'five-days', ts: ago(120), userId: 'u1', isBot: false },
      { id: 'two-days', ts: ago(48), tmid: 't9', userId: 'u2', isBot: false },
      { id: 'an-hour', ts: ago(1), tmid: 't8', userId: 'u1', isBot: false },
    ];
    expect(await backfillRoom(room, now)).toBe(3);
    // each is recorded, the old two as context no turn answers, the fresh one as before
    expect(state.handled.sort()).toEqual(['an-hour', 'five-days', 'two-days']);
    expect([...state.late].sort()).toEqual(['five-days', 'two-days']);
    // one fact for the room's agent, naming both, asking for one post: no reply one by one
    expect(state.cased).toHaveLength(1);
    const note = state.cased[0] as {
      thread: string;
      input: { note: string; tell: string; late: string[] };
    };
    expect(note.input.tell).toBe('core');
    expect(note.input.late.sort()).toEqual(['five-days', 'two-days']);
    expect(note.thread).toBe('t9');
    expect(note.input.note).toMatch(/ONE post/);
  });
  it('a late thread whose result is on the record is no line of the note (FB-1611), a day-fresh one is handed on', async () => {
    state.history = [
      { id: 'settled', ts: ago(30), tmid: 't1', userId: 'u1', isBot: false },
      { id: 'settled-today', ts: ago(3), tmid: 't2', userId: 'u1', isBot: false },
      { id: 'open', ts: ago(30), tmid: 't3', userId: 'u1', isBot: false },
    ];
    state.results = new Map([
      ['t1', new Date(ago(20))],
      ['t2', new Date(ago(1))],
    ]);
    expect(await backfillRoom(room, now)).toBe(3);
    expect([...state.late].sort()).toEqual(['open', 'settled']);
    const note = state.cased[0] as { input: { note: string; late: string[] } };
    expect(note.input.late).toEqual(['open']);
    expect(note.input.note).toMatch(/never tell a person their request is stuck or unchanged/);
  });
  it('an old message a newer one followed in its thread is context to it, and gathers nothing', async () => {
    state.history = [
      { id: 'old', ts: ago(30), tmid: 't1', userId: 'u1', isBot: false },
      { id: 'new', ts: ago(2), tmid: 't1', userId: 'u1', isBot: false },
    ];
    expect(await backfillRoom(room, now)).toBe(2);
    expect([...state.late]).toEqual(['old']);
    expect(state.cased).toHaveLength(0);
  });
  it('a message within the day is taken as new, and gathers nothing', async () => {
    state.history = [{ id: 'today', ts: ago(23), userId: 'u1', isBot: false }];
    expect(await backfillRoom(room, now)).toBe(1);
    expect(state.late.size).toBe(0);
    expect(state.cased).toHaveLength(0);
  });
});
