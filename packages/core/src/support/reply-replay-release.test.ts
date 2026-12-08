// @direct-test-of packages/core/src/support/reply-replay-release.ts
// @direct-test-of packages/core/src/support/thread-fixture-export.ts
// @direct-test-of packages/core/src/support/reply-replay-store.ts
// ISS-1528 (orchestrator ruling 2026-12-02): core runs the export and the per-release replay itself.
// Proven over planted, synthetic data with a stubbed model and a stubbed thread reader: no stored
// message is read. Each break is planted and seen red: a fixture read from storage (not disk), a fail
// reopening the issues the release named, a missing fixture giving not_run by its configured name.
import { describe, expect, it, vi } from 'vitest';
import type { RoomReplyMetrics } from './reply-metrics.js';
import { exportAndNameUnseen, type ReplayDeps, replayOnShip } from './reply-replay-release.js';
import type { ReplayStore } from './reply-replay-store.js';
import type { ReplayThread } from './reply-replay-threads.js';
import type { RoomRow } from './store.js';
import { SYNTHETIC_ROWS } from './thread-fixture.fixture.js';
import type { ThreadFixture, ThreadRow } from './thread-fixture.js';
import { exportConfiguredThreads } from './thread-fixture-export.js';

const ROOM = { id: 'room-1', projectId: 'project-1', kind: 'support' } as unknown as RoomRow;
const THREADS: ReplayThread[] = [
  { name: 'planted-one', thread: 'planted-thread-id-1', label: 'a planted thread' },
  { name: 'planted-two', thread: 'planted-thread-id-2', label: 'a second planted thread' },
];
/** The deploy time of the build the planted release names (ISS-1596). */
const SHIPPED_AT = new Date('2026-12-04T20:19:00.000Z');
const ROOM_FILE = 'packages/core/src/guides/room-agent-guide.ts';

/** An in-memory store: what the database would keep, with every save visible to the test. */
function memoryStore(rooms: Record<string, RoomRow[]>, terms: string[] = []) {
  const fixtures = new Map<string, ThreadFixture>();
  const checks = new Map<string, { verdict: string; reason: string; reopened: string[] }>();
  const unseen: string[] = [];
  const store: ReplayStore = {
    roomsOfThread: async (t) => rooms[t] ?? [],
    termsOf: async () => terms,
    saveFixture: async (i) => void fixtures.set(i.name, i.fixture),
    fixtures: async () => [...fixtures].map(([name, fixture]) => ({ name, fixture })),
    checkedRun: async (r) => checks.has(r) && checks.get(r)?.verdict !== 'error',
    unreplayed: async () => unseen,
    shippedAt: async () => SHIPPED_AT,
    nextShippedAfter: async () => null,
    saveCheck: async (i) =>
      void checks.set(i.runId, {
        verdict: i.report.verdict,
        reason: i.report.reason,
        reopened: i.reopened,
      }),
  };
  return { store, fixtures, checks, unseen };
}

const readPlanted = async (): Promise<ThreadRow[]> => SYNTHETIC_ROWS;
const good = async () => ({
  ok: true as const,
  text: 'Your account is unlocked; try signing in again.',
});
const wordy = async () => ({
  ok: true as const,
  text: `${'Here is a long account of what I looked at and why. '.repeat(30)}Open /home/dev/app/logs to see it.`,
});

function run(
  deps: Partial<ReplayDeps> & { store: ReplayStore },
  paths: Record<string, string[]> = {
    'issue-a': [ROOM_FILE],
    'issue-b': ['packages/web-v2/src/app.tsx'],
  },
) {
  const reopened: string[] = [];
  const whats: string[] = [];
  const modelCalls: string[] = [];
  const model = deps.model ?? good;
  return replayOnShip(
    { projectId: 'project-1', runId: 'run-1', version: '1.2.3', issueIds: Object.keys(paths) },
    {
      read: readPlanted,
      threads: THREADS,
      rooms: async () => [],
      pathsOf: async () => new Map(Object.entries(paths)),
      reopen: async ({ issueId, what }) => {
        reopened.push(issueId);
        whats.push(what);
        return 'reopened';
      },
      ownerIssue: async (_project, seq) => `owner-${seq}`,
      ...deps,
      model: async (req) => {
        modelCalls.push(req.user);
        return model(req);
      },
    },
  ).then((outcome) => ({ outcome, reopened, whats, modelCalls }));
}

describe('core exports the configured threads into its own storage', () => {
  it('writes a masked fixture per thread; no planted secret, address or thread id is in what it keeps', async () => {
    const { store, fixtures } = memoryStore({
      'planted-thread-id-1': [ROOM],
      'planted-thread-id-2': [ROOM],
    });
    const report = await exportConfiguredThreads({ store, read: readPlanted, threads: THREADS });
    expect(report.map((r) => [r.name, r.status])).toEqual([
      ['planted-one', 'exported'],
      ['planted-two', 'exported'],
    ]);
    const kept = JSON.stringify([...fixtures.values()]);
    expect(kept).not.toContain('ghp_');
    expect(kept).not.toContain('planted.example.com');
    expect(kept).not.toContain('planted-thread-id');
    expect(fixtures.get('planted-one')?.synthetic).toBe(false);
    expect(fixtures.get('planted-one')?.masking.text).toContain('scrubPersonalData');
    expect(JSON.stringify(report)).not.toContain('Your account is unlocked');
  });

  it('keeps the project’s own terms in what it stores', async () => {
    const { store, fixtures } = memoryStore({ 'planted-thread-id-1': [ROOM] }, [
      'Sign In',
      'Account',
    ]);
    await exportConfiguredThreads({ store, read: readPlanted, threads: THREADS.slice(0, 1) });
    const reply = fixtures.get('planted-one')?.replies[0]?.text ?? '';
    expect(reply).toContain('sign-in');
  });

  it('names a thread no room holds, a thread two rooms hold, and a refused export, writing nothing for them', async () => {
    const { store, fixtures } = memoryStore({
      'planted-thread-id-2': [ROOM, { ...ROOM, id: 'room-2' }],
    });
    const report = await exportConfiguredThreads({
      store,
      read: async () => {
        throw new Error("the thread fixture's m1 text still holds a secret shape");
      },
      threads: THREADS,
    });
    expect(report.map((r) => r.status)).toEqual(['thread_not_found', 'thread_in_several_rooms']);
    const refused = await exportConfiguredThreads({
      store: memoryStore({ 'planted-thread-id-1': [ROOM] }).store,
      read: async () => {
        throw new Error("the thread fixture's m1 text still holds a secret shape");
      },
      threads: THREADS.slice(0, 1),
    });
    expect(refused[0]).toMatchObject({ name: 'planted-one', status: 'refused' });
    expect(fixtures.size).toBe(0);
  });
});

describe('the release replay runs as core’s own step on a shipped release', () => {
  const both = { 'planted-thread-id-1': [ROOM], 'planted-thread-id-2': [ROOM] };

  it('planted red: a release touching no room agent file runs nothing but leaves a not_required row saying why', async () => {
    const { store, checks, fixtures } = memoryStore(both);
    const out = await run({ store }, { 'issue-b': ['packages/web-v2/src/app.tsx'] });
    expect(out.outcome?.report.verdict).toBe('not_required');
    expect(out.modelCalls).toEqual([]);
    expect(fixtures.size).toBe(0);
    expect(checks.get('run-1')).toMatchObject({ verdict: 'not_required' });
    expect(checks.get('run-1')?.reason).toContain('touches no room agent file');
  });

  it('planted red: a release whose issues have no changed paths recorded leaves a not_required row saying so, never nothing', async () => {
    const { store, checks } = memoryStore(both);
    await run({ store }, { 'issue-a': [] });
    expect(checks.get('run-1')?.verdict).toBe('not_required');
    expect(checks.get('run-1')?.reason).toContain('none has changed paths recorded');
  });

  it('planted red: a handler failure keeps an error row with the error text, throws, and a retry runs again', async () => {
    const { store, checks } = memoryStore(both);
    await expect(
      run({
        store,
        model: async () => {
          throw new Error('model exploded');
        },
      }),
    ).rejects.toThrow('model exploded');
    expect(checks.get('run-1')).toMatchObject({ verdict: 'error' });
    expect(checks.get('run-1')?.reason).toContain('model exploded');
    const retry = await run({ store });
    expect(retry.outcome?.report.verdict).toBe('pass');
    expect(checks.get('run-1')?.verdict).toBe('pass');
  });

  it('planted red: a configured thread that matches no stored thread is named in a not_run, over a pass of the others', async () => {
    const { store, checks } = memoryStore({ 'planted-thread-id-1': [ROOM] });
    await run({ store });
    expect(checks.get('run-1')?.verdict).toBe('not_run');
    expect(checks.get('run-1')?.reason).toContain('planted-two');
    expect(checks.get('run-1')?.reason).toContain('thread_not_found');
  });

  it('the daily export names the shipped releases no row covers', async () => {
    const { store, unseen } = memoryStore(both);
    unseen.push('9.9.9');
    const warned: unknown[] = [];
    const { logger } = await import('../lib/logger.js');
    const spy = vi
      .spyOn(logger, 'warn')
      .mockImplementation(((o: unknown) => void warned.push(o)) as never);
    await exportAndNameUnseen({ store, read: readPlanted, threads: THREADS });
    spy.mockRestore();
    expect(JSON.stringify(warned)).toContain('9.9.9');
  });

  it('reads the fixtures from storage after core exported them, and keeps a pass on the run', async () => {
    const { store, checks, fixtures } = memoryStore(both);
    const out = await run({ store });
    expect(fixtures.size).toBe(2);
    expect(out.modelCalls.length).toBeGreaterThan(0);
    expect(out.outcome?.report.verdict).toBe('pass');
    expect(out.outcome?.named).toEqual(['issue-a']);
    expect(checks.get('run-1')).toMatchObject({ verdict: 'pass', reopened: [] });
    expect(out.reopened).toEqual([]);
  });

  it('planted red: a reply that breaks a rule fails the run, naming thread and rule, and reopens only the issue that touched the room agent', async () => {
    const { store, checks } = memoryStore(both);
    const out = await run({ store, model: wordy });
    expect(out.outcome?.report.verdict).toBe('fail');
    const reason = checks.get('run-1')?.reason ?? '';
    expect(reason).toContain('thread planted-one');
    expect(reason).toMatch(/breaks (short|no_box_path)/);
    expect(out.reopened).toEqual(['issue-a']);
    expect(checks.get('run-1')?.reopened).toEqual(['issue-a']);
    expect(out.reopened).not.toContain('issue-b');
  });

  it('planted red: a configured thread with no stored fixture is not_run, named, never a pass', async () => {
    const { store, checks } = memoryStore({ 'planted-thread-id-1': [ROOM] });
    const out = await run({ store });
    expect(out.outcome?.report.verdict).toBe('not_run');
    expect(checks.get('run-1')?.verdict).toBe('not_run');
    expect(checks.get('run-1')?.reason).toContain('planted-two');
    expect(out.reopened).toEqual([]);
  });

  it('with no thread exported at all it is not_run naming each, and calls no model', async () => {
    const { store } = memoryStore({});
    const out = await run({ store });
    expect(out.outcome?.report.verdict).toBe('not_run');
    expect(out.outcome?.report.reason).toContain('planted-one, planted-two');
    expect(out.modelCalls).toEqual([]);
  });

  it('a model that cannot answer is not_run', async () => {
    const { store } = memoryStore(both);
    const out = await run({
      store,
      model: async () => ({ ok: false, why: 'MODEL_DOWN: timeout' }),
    });
    expect(out.outcome?.report.verdict).toBe('not_run');
    expect(out.outcome?.report.reason).toContain('MODEL_DOWN');
  });

  it('a redelivery of the same ship runs and reopens nothing twice', async () => {
    const { store } = memoryStore(both);
    const first = await run({ store, model: wordy });
    const again = await run({ store, model: wordy });
    expect(first.reopened).toEqual(['issue-a']);
    expect(again.outcome).toBeNull();
    expect(again.modelCalls).toEqual([]);
    expect(again.reopened).toEqual([]);
  });
});

// ISS-1534 (owner 2026-12-03): a release touching the room agent also counts the last week of real
// replies per user room against the owner's computational rules (length is none), and names the room and the rule of each breach.
describe('the release replay counts the real replies against the owner’s computational rules (ISS-1534)', () => {
  const both = { 'planted-thread-id-1': [ROOM], 'planted-thread-id-2': [ROOM] };
  const room = (o: Partial<RoomReplyMetrics>): RoomReplyMetrics => ({
    room: 'room-a',
    replies: 20,
    medianLength: 150,
    p90Length: 300,
    overLong: 0,
    shareOverLong: 0,
    screenAnswers: 0,
    screenAnswersWithImage: 0,
    flowAnswers: 0,
    flowAnswersWithImage: 0,
    maxPostsPerMessage: 0,
    images: 0,
    maxBurst: 1,
    hedged: 0,
    ledgered: 0,
    overBudget: 0,
    correctionPosts: 0,
    askOverLimit: 0,
    askWithoutRecommendation: 0,
    escalationPosts: 0,
    placePosts: 0,
    coordinationPosts: 0,
    uninvestigatedOutcomes: 0,
    unpostedTells: 0,
    editedTells: 0,
    lateEdits: 0,
    ...o,
  });

  it('planted red: a room with an internal-text reply is named by room and rule on a pass, the verdict stays the check’s and only the rule’s owner is reopened', async () => {
    const { store, checks } = memoryStore(both);
    const out = await run({
      store,
      rooms: async () => [room({}), room({ room: 'room-b', ledgered: 1 })],
    });
    expect(out.outcome?.report.verdict).toBe('pass');
    expect(out.reopened).toEqual(['owner-1534']);
    const reason = checks.get('run-1')?.reason ?? '';
    expect(reason).toContain(
      'reply rules breached over replies made on release 1.2.3 from its deploy',
    );
    expect(reason).toContain('room room-b, rule ledger_text');
    expect(reason).not.toContain('room-a');
  });

  it('names every rule a room breaks, and says so when all hold', async () => {
    const broken = await run({
      store: memoryStore(both).store,
      rooms: async () => [
        room({ ledgered: 3, maxBurst: 4, escalationPosts: 1, askWithoutRecommendation: 1 }),
      ],
    });
    expect(broken.outcome?.report.reason).toContain('rule escalation_post');
    expect(broken.outcome?.report.reason).toContain('rule ask_recommendation');
    expect(broken.outcome?.report.reason).toContain('rule ledger_text');
    expect(broken.outcome?.report.reason).toContain('rule burst');
    const held = await run({ store: memoryStore(both).store, rooms: async () => [room({})] });
    expect(held.outcome?.report.reason).toContain('reply rules held over 1 user room(s)');
  });

  // owner 2026-12-04: red before the fix, a median of 900 named median_length on the release record
  it('length is no rule: a room of long, compliant replies is held', async () => {
    const out = await run({
      store: memoryStore(both).store,
      rooms: async () => [
        room({ medianLength: 900, p90Length: 2000, overLong: 20, shareOverLong: 1 }),
      ],
    });
    expect(out.outcome?.report.reason).toContain('reply rules held over 1 user room(s)');
    expect(out.outcome?.report.reason).not.toContain('median_length');
  });

  it('counts from the deploy of the build the release names until now, and says a count that failed, never skipping it', async () => {
    const seen: [Date, Date][] = [];
    const now = new Date('2026-12-05T12:00:00Z');
    await run({
      store: memoryStore(both).store,
      now: () => now,
      rooms: async (since, until) => {
        seen.push([since, until]);
        return [];
      },
    });
    expect(seen[0]?.[0].toISOString()).toBe(SHIPPED_AT.toISOString());
    expect(seen[0]?.[1].toISOString()).toBe('2026-12-05T12:00:00.000Z');
    const failed = await run({
      store: memoryStore(both).store,
      rooms: async () => {
        throw new Error('the replies table is unreadable');
      },
    });
    expect(failed.outcome?.report.reason).toContain(
      'reply rules not counted: the replies table is unreadable',
    );
  });

  it('counts nothing on a release that touches no room agent file', async () => {
    let counted = 0;
    await run(
      {
        store: memoryStore(both).store,
        rooms: async () => {
          counted += 1;
          return [];
        },
      },
      { 'issue-b': ['packages/web-v2/src/app.tsx'] },
    );
    expect(counted).toBe(0);
  });
});

describe('a release replay judges only the replies made on the build it names (ISS-1596)', () => {
  const both = { 'planted-thread-id-1': [ROOM], 'planted-thread-id-2': [ROOM] };
  const PRE = new Date('2026-12-04T12:00:00Z');
  const POST = new Date('2026-12-04T21:00:00Z');
  const zero = {
    room: 'room-a',
    replies: 10,
    medianLength: 100,
    p90Length: 100,
    overLong: 0,
    shareOverLong: 0,
    screenAnswers: 0,
    screenAnswersWithImage: 0,
    flowAnswers: 0,
    flowAnswersWithImage: 0,
    maxPostsPerMessage: 0,
    images: 0,
    maxBurst: 1,
    hedged: 0,
    ledgered: 0,
    overBudget: 0,
    correctionPosts: 0,
    askOverLimit: 0,
    askWithoutRecommendation: 0,
    escalationPosts: 0,
    placePosts: 0,
    coordinationPosts: 0,
    uninvestigatedOutcomes: 0,
    unpostedTells: 0,
    editedTells: 0,
    lateEdits: 0,
  } as RoomReplyMetrics;
  /** The replies table as the clock sees it: a breach is a reply made at `at`, counted only inside the window. */
  const repliesAt = (at: Date, o: Partial<RoomReplyMetrics>) => async (since: Date, until: Date) =>
    at >= since && at < until ? [{ ...zero, ...o }] : [{ ...zero }];

  it('planted red: a breach made before the deploy is not in the reason and reopens nothing (red on the 7-day window)', async () => {
    const { store, checks } = memoryStore(both);
    const out = await run({
      store,
      now: () => new Date('2026-12-05T12:00:00Z'),
      rooms: repliesAt(PRE, { ledgered: 5, maxBurst: 4 }),
    });
    expect(out.reopened).toEqual([]);
    const reason = checks.get('run-1')?.reason ?? '';
    expect(reason).not.toContain('ledger_text');
    expect(reason).not.toContain('burst');
    expect(reason).toContain('reply rules held');
  });

  it('planted red: a breach made after the deploy reopens the issue that owns its rule with the breach attached, never the carried issue', async () => {
    const { store } = memoryStore(both);
    const out = await run({
      store,
      now: () => new Date('2026-12-05T12:00:00Z'),
      rooms: repliesAt(POST, { ledgered: 5, maxBurst: 4, uninvestigatedOutcomes: 2 }),
    });
    expect(out.outcome?.report.verdict).toBe('pass');
    expect(out.reopened.sort()).toEqual(['owner-1534', 'owner-1535']);
    expect(out.reopened).not.toContain('issue-a');
    expect(out.outcome?.reopened.sort()).toEqual(['owner-1534', 'owner-1535']);
    const whats = out.whats.join(' | ');
    expect(whats).toContain('rule ledger_text');
    expect(whats).toContain('rule no_investigation');
    expect(whats).toContain('1.2.3');
  });

  it('the reason names the window and the build it counted', async () => {
    const { store, checks } = memoryStore(both);
    await run({ store, now: () => new Date('2026-12-05T12:00:00Z'), rooms: async () => [zero] });
    const reason = checks.get('run-1')?.reason ?? '';
    expect(reason).toContain('release 1.2.3');
    expect(reason).toContain('2026-12-04T20:19:00.000Z');
    expect(reason).toContain('2026-12-05T12:00:00.000Z');
  });

  it('a release whose deploy time is unknown counts nothing and says so', async () => {
    const mem = memoryStore(both);
    let counted = 0;
    const out = await run({
      store: { ...mem.store, shippedAt: async () => null },
      rooms: async () => {
        counted += 1;
        return [{ ...zero, ledgered: 9 }];
      },
    });
    expect(counted).toBe(0);
    expect(out.reopened).toEqual([]);
    expect(mem.checks.get('run-1')?.reason).toContain('no deploy time is known for release 1.2.3');
  });

  it('a failed check never carries the room bars in the reason it sends the carried issue back with', async () => {
    const { store } = memoryStore(both);
    const out = await run({
      store,
      model: wordy,
      now: () => new Date('2026-12-05T12:00:00Z'),
      rooms: repliesAt(POST, { ledgered: 5 }),
    });
    expect(out.outcome?.report.verdict).toBe('fail');
    expect(out.reopened).toContain('issue-a');
    const carried = out.whats.find((w) => w.includes('failed'));
    expect(carried).toBeDefined();
    expect(carried).not.toContain('ledger_text');
  });
});
