// The planted harness of the release replay's tests (ISS-1528, ISS-1534): an in-memory store, a stubbed
// model and thread reader, and a user room's metrics builder. Nothing here reads a stored message.
import { caseFiguresOf } from './reply-case-figures.js';
import type { RoomReplyMetrics } from './reply-metrics.js';
import { type ReplayDeps, replayOnShip } from './reply-replay-release.js';
import type { PreviousReplay, ReplayStore } from './reply-replay-store.js';
import type { ReplayThread } from './reply-replay-threads.js';
import type { RoomRow } from './store.js';
import { SYNTHETIC_ROWS } from './thread-fixture.fixture.js';
import type { ThreadFixture, ThreadRow } from './thread-fixture.js';

export const ROOM = { id: 'room-1', projectId: 'project-1', kind: 'support' } as unknown as RoomRow;
export const THREADS: ReplayThread[] = [
  { name: 'planted-one', thread: 'planted-thread-id-1', label: 'a planted thread' },
  { name: 'planted-two', thread: 'planted-thread-id-2', label: 'a second planted thread' },
];
/** The deploy time of the build the planted release names (ISS-1596). */
export const SHIPPED_AT = new Date('2026-12-04T20:19:00.000Z');
export const ROOM_FILE =
  'packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql';

export const ISS_2318_FILES_1182 = [
  'changelog.d/b79-pictures.fixed.md',
  'packages/core/drizzle/migrations/0906_the_room_reply_guide_spells_out_a_masters_picture_calls.sql',
  'packages/core/drizzle/migrations/meta/_journal.json',
  'packages/core/src/masters/owed-direct.test.ts',
  'packages/core/src/masters/pass-order.ts',
  'packages/core/src/support/draft-check.ts',
  'packages/core/src/support/master-draft-check.ts',
  'packages/core/src/support/master-post-answer.ts',
  'packages/core/src/support/master-thread-read.ts',
  'packages/core/src/support/reply-shape-days.ts',
  'packages/core/src/support/reply-shape-rules.test.ts',
  'packages/core/src/support/reply-shape.ts',
];

export const RELEASE_1182: Record<string, string[]> = {
  'iss-2318': [],
  'iss-2304': ['packages/core/src/criteria/verdict-counts.ts'],
  'iss-2369': ['packages/runner/src/checkout.rs'],
  'iss-2284': ['packages/runner/src/pane_exit.rs'],
  'iss-2359': ['packages/core/src/guides/master-access.test.ts'],
};

/** An in-memory store: what the database would keep, with every save visible to the test. */
export function memoryStore(
  rooms: Record<string, RoomRow[]>,
  terms: string[] = [],
  previous: PreviousReplay | null = null,
) {
  const fixtures = new Map<string, ThreadFixture>();
  const checks = new Map<string, { verdict: string; reason: string; reopened: string[] }>();
  const unseen: string[] = [];
  const saved: PreviousReplay[] = [];
  const store: ReplayStore = {
    roomsOfThread: async (t) => rooms[t] ?? [],
    termsOf: async () => terms,
    saveFixture: async (i) => void fixtures.set(i.name, i.fixture),
    fixtures: async () => [...fixtures].map(([name, fixture]) => ({ name, fixture })),
    checkedRun: async (r) => checks.has(r) && checks.get(r)?.verdict !== 'error',
    unreplayed: async () => unseen,
    shippedAt: async () => SHIPPED_AT,
    nextShippedAfter: async () => null,
    previousReplay: async () => previous,
    saveCheck: async (i) => {
      checks.set(i.runId, {
        verdict: i.report.verdict,
        reason: i.report.reason,
        reopened: i.reopened,
      });
      saved.push({
        version: i.version,
        findings: i.report.findings,
        barBreaches: i.barBreaches ?? null,
      });
    },
  };
  return { store, fixtures, checks, unseen, saved };
}

export const readPlanted = async (): Promise<ThreadRow[]> => SYNTHETIC_ROWS;
export const good = async () => ({
  ok: true as const,
  text: 'Your account is unlocked; try signing in again.',
});
export const wordy = async () => ({
  ok: true as const,
  text: `${'Here is a long account of what I looked at and why. '.repeat(30)}Open /home/dev/app/logs to see it.`,
});

export function run(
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
      rangeOf: async () => null,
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

export const roomMetrics = (o: Partial<RoomReplyMetrics>): RoomReplyMetrics => ({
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
  reuseHits: 0,
  ...caseFiguresOf([], undefined, 0),
  ...o,
});
