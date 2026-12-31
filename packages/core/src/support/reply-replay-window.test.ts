// @direct-test-of packages/core/src/support/reply-replay-release.ts
// @direct-test-of packages/core/src/support/thread-fixture-export.ts
// @direct-test-of packages/core/src/support/reply-replay-store.ts
// ISS-1534 (reopened 2026-12-09): a release's replay counts the replies made on its own build only, from
// its deploy until the next release of the project shipped; and a thread two rooms hold names its room.
import { describe, expect, it } from 'vitest';
import type { RoomReplyMetrics } from './reply-metrics.js';
import { type ReplayDeps, replayOnShip } from './reply-replay-release.js';
import type { PreviousReplay, ReplayStore } from './reply-replay-store.js';
import { REPLAY_THREADS, type ReplayThread } from './reply-replay-threads.js';
import type { RoomRow } from './store.js';
import { SYNTHETIC_ROWS } from './thread-fixture.fixture.js';
import { exportConfiguredThreads } from './thread-fixture-export.js';

const ROOM = { id: 'room-1', projectId: 'project-1', kind: 'support' } as unknown as RoomRow;
const THREAD: ReplayThread = {
  name: 'planted-one',
  thread: 'planted-thread-id-1',
  label: 'planted',
};
const SHIPPED = new Date('2026-12-04T20:19:00.000Z');
const NOW = new Date('2026-12-05T12:00:00Z');
const NEXT = new Date('2026-12-05T06:00:00Z');
const zero = {
  room: 'room-a',
  ledgered: 0,
  maxBurst: 0,
} as unknown as RoomReplyMetrics;

function memory(
  rooms: RoomRow[],
  next: Date | null = null,
  previous: PreviousReplay | null = null,
) {
  const checks = new Map<string, { reason: string }>();
  const fixtures = new Map<string, unknown>();
  const store: ReplayStore = {
    roomsOfThread: async () => rooms,
    termsOf: async () => [],
    saveFixture: async (i) => void fixtures.set(i.name, i.fixture),
    fixtures: async () => [],
    checkedRun: async () => false,
    unreplayed: async () => [],
    shippedAt: async () => SHIPPED,
    nextShippedAfter: async () => next,
    previousReplay: async () => previous,
    saveCheck: async (i) => void checks.set(i.runId, { reason: i.report.reason }),
  };
  return { store, checks, fixtures };
}

const repliesAt = (at: Date) => async (since: Date, until: Date) =>
  at >= since && at < until ? [{ ...zero, ledgered: 5 }] : [{ ...zero }];

function ship(store: ReplayStore, rooms: NonNullable<ReplayDeps['rooms']>) {
  const reopened: string[] = [];
  return replayOnShip(
    { projectId: 'project-1', runId: 'run-1', version: '1.2.3', issueIds: ['issue-a'] },
    {
      store,
      read: async () => SYNTHETIC_ROWS,
      threads: [THREAD],
      rangeOf: async () => null,
      pathsOf: async () =>
        new Map([
          [
            'issue-a',
            [
              'packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql',
            ],
          ],
        ]),
      model: async () => ({ ok: true as const, text: 'Your account is unlocked; try again.' }),
      rooms,
      reopen: async ({ issueId }) => {
        reopened.push(issueId);
        return 'reopened';
      },
      ownerIssue: async (_p, seq) => `owner-${seq}`,
      now: () => NOW,
    },
  ).then(() => reopened);
}

describe('a release counts the replies of its own build only', () => {
  it("planted red: a breach made on the next release's build is not this release's (red on until = now)", async () => {
    const mem = memory([ROOM], NEXT);
    const reopened = await ship(mem.store, repliesAt(new Date('2026-12-05T08:00:00Z')));
    expect(reopened).toEqual([]);
    const reason = mem.checks.get('run-1')?.reason ?? '';
    expect(reason).not.toContain('ledger_text');
    expect(reason).toContain(`until ${NEXT.toISOString()}`);
  });

  it('a breach made before the next release shipped still reopens its owner', async () => {
    const mem = memory([ROOM], NEXT, {
      version: '1.2.2',
      findings: [],
      barBreaches: [{ room: 'room-a', rule: 'ledger_text' }],
    });
    expect(await ship(mem.store, repliesAt(new Date('2026-12-05T02:00:00Z')))).toEqual([
      'owner-1534',
    ]);
  });

  it('an empty window says so and reopens nothing', async () => {
    const mem = memory([ROOM], SHIPPED);
    let counted = 0;
    const reopened = await ship(mem.store, async () => {
      counted += 1;
      return [{ ...zero, ledgered: 9 }];
    });
    expect(counted).toBe(0);
    expect(reopened).toEqual([]);
    expect(mem.checks.get('run-1')?.reason).toContain('window of release 1.2.3 is empty');
  });
});

describe('a thread two rooms hold', () => {
  const two = [ROOM, { ...ROOM, id: 'room-2' }];

  it('unpinned, is read from the room holding most of its replies, and the report says which', async () => {
    const mem = memory(two);
    const kept: string[] = [];
    const store = {
      ...mem.store,
      saveFixture: async (i: { roomId: string }) => void kept.push(i.roomId),
    };
    const fewer = SYNTHETIC_ROWS.filter((r) => r.kind !== 'reply');
    const out = await exportConfiguredThreads({
      store: store as ReplayStore,
      read: async (room) => (room.id === 'room-2' ? SYNTHETIC_ROWS : fewer),
      threads: [THREAD],
    });
    expect(out[0]).toMatchObject({ status: 'exported' });
    expect(out[0]?.detail).toMatch(/2 rooms hold .*planted-one.*most of its replies/u);
    expect(kept).toEqual(['room-2']);
  });

  it('exports from its pinned room, and a pin the thread is not in is refused', async () => {
    const mem = memory(two);
    const read = async () => SYNTHETIC_ROWS;
    const kept = await exportConfiguredThreads({
      store: mem.store,
      read,
      threads: [{ ...THREAD, room: 'room-2' }],
    });
    expect(kept[0]).toMatchObject({ status: 'exported' });
    const wrong = await exportConfiguredThreads({
      store: mem.store,
      read,
      threads: [{ ...THREAD, room: 'room-9' }],
    });
    expect(wrong[0]).toMatchObject({ status: 'thread_not_found' });
  });
});

// ISS-2398 c4: #SidCRM is replayed over 18 to 21 December alone, so its figures are that window's
describe('a thread configured with days', () => {
  it('exports only the rows of those days, and the SidCRM thread names 18 to 21 December', async () => {
    const mem = memory([ROOM]);
    const saved: { replies: unknown[] }[] = [];
    const store = {
      ...mem.store,
      saveFixture: async (i: { fixture: { replies: unknown[] } }) => void saved.push(i.fixture),
    };
    const at = (iso: string) => SYNTHETIC_ROWS.map((r) => ({ ...r, createdAt: new Date(iso) }));
    const rows = [...at('2026-12-17T23:59:00Z'), ...at('2026-12-19T10:00:00Z')];
    const days = { from: '2026-12-18', to: '2026-12-21' };
    const out = await exportConfiguredThreads({
      store: store as ReplayStore,
      read: async () => rows,
      threads: [{ ...THREAD, days }],
    });
    expect(out[0]).toMatchObject({ status: 'exported', replies: saved[0]?.replies.length });
    expect(saved[0]?.replies.length).toBe(SYNTHETIC_ROWS.filter((r) => r.kind === 'reply').length);
    const outside = await exportConfiguredThreads({
      store: mem.store,
      read: async () => at('2026-12-22T00:00:00Z'),
      threads: [{ ...THREAD, days }],
    });
    expect(outside[0]?.detail).toContain('from 2026-12-18 to 2026-12-21');
    expect(REPLAY_THREADS.find((t) => t.name === 'sidcrm-group')?.days).toEqual(days);
  });
});
