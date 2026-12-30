/**
 * ISS-1528 (orchestrator ruling 2026-12-02): a release that touched a room agent file is replayed by
 * core as a step of its own; a fail sends the room-agent issues of the release back through the
 * fail-reopen path, and the conclusion is kept on the release run. Over the real issues, transitions,
 * stalls and replay tables, with a stubbed model and a stubbed thread reader: no stored message is read.
 * The planted breaks: a fail reopens the issue that touched the room agent and no other; a release
 * whose fixtures are missing keeps not_run by name and reopens nothing.
 */

// @direct-test-of packages/core/src/issues/fail-reopen.ts
// @direct-test-of packages/core/src/support/reply-replay-release.ts
// @direct-test-of packages/core/src/support/reply-replay-store.ts
// @direct-test-of packages/core/src/db/schema-support-replay.ts
// @direct-test-of packages/core/src/support/reply-replay-ports.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { reopenOnCheckFail } from '../../src/issues/index.js';
import { declareOutboxQueues } from '../../src/outbox/queues.js';
import { isBossStarted, startBoss } from '../../src/queue/boss.js';
import { provideSupportReplayPorts } from '../../src/support/index.js';
import { replayOnShip } from '../../src/support/reply-replay-release.js';
import type { ReplayStore } from '../../src/support/reply-replay-store.js';
import { dbReplayStore, replayCheckOfRun } from '../../src/support/reply-replay-store.js';
import { SYNTHETIC_ROWS } from '../../src/support/thread-fixture.fixture.js';
import { type ThreadFixture, threadFixtureOf } from '../../src/support/thread-fixture.js';
import { issue, type World, world } from '../helpers/forecast-world.js';

let w: World;
beforeAll(async () => {
  w = await world();
  // a move writes through the queue, and the reopen reaches the replay through the port the entry fills
  if (!isBossStarted()) {
    await startBoss();
    await declareOutboxQueues();
  }
  provideSupportReplayPorts({ reopenOnCheckFail });
}, 120_000);

const ROOM_FILE = 'packages/core/src/support/room-conduct.ts';
const THREADS = [
  { name: 'planted-thread', thread: 'planted-thread-id', label: 'a planted thread' },
];

/** A landed issue that changed `paths`, waiting on its release. */
async function landed(paths: string[]): Promise<string> {
  const { id } = await issue(w, {
    createdAt: new Date(),
    status: 'awaiting_release',
    mergedAt: new Date(),
  });
  const mergedPaths = {
    commit: 'a'.repeat(40),
    read: 'box',
    changes: paths.map((path) => ({ path, change: 'changed' })),
  };
  await db.execute(
    sql`UPDATE issues SET merged_paths = ${JSON.stringify(mergedPaths)}::jsonb WHERE id = ${id}`,
  );
  return id;
}

const statusOf = async (id: string): Promise<string> => {
  const [row] = (await db.execute(sql`SELECT status FROM issues WHERE id = ${id}`)) as unknown as {
    status: string;
  }[];
  return row?.status as string;
};

/** Storage as the export would leave it, over the real check table: the fixtures are planted, never read from a room. */
const storeWith = (fixtures: ThreadFixture[]): ReplayStore => ({
  ...dbReplayStore,
  roomsOfThread: async () => [],
  saveFixture: async () => undefined,
  fixtures: async () => fixtures.map((fixture) => ({ name: 'planted-thread', fixture })),
});

const planted = (): ThreadFixture =>
  threadFixtureOf({
    rows: SYNTHETIC_ROWS,
    roomKind: 'support',
    label: 'planted',
    synthetic: false,
  });

const wordy = async () => ({
  ok: true as const,
  text: `${'Here is a long account of what I looked at and why. '.repeat(30)}Open /home/dev/app/logs.`,
});

describe('a failed replay sends the release’s room-agent issues back, and keeps its conclusion', () => {
  it('a first fail only warns; the same thread and rule failing again reopens the issue that touched the room agent, not the one that did not, and keeps fail on the run', async () => {
    const touched = await landed([ROOM_FILE]);
    const other = await landed(['packages/web-v2/src/app.tsx']);
    const firstRun = randomUUID();
    const first = await replayOnShip(
      { projectId: w.projectId, runId: firstRun, version: '9.9.8', issueIds: [touched, other] },
      { store: storeWith([planted()]), model: wordy, threads: THREADS },
    );
    expect(first?.report.verdict).toBe('fail');
    expect(first?.reopened).toEqual([]);
    expect(await statusOf(touched)).toBe('awaiting_release');
    expect((await replayCheckOfRun(firstRun))?.reason).toContain('warning only, first sighting');
    const runId = randomUUID();
    const out = await replayOnShip(
      { projectId: w.projectId, runId, version: '9.9.9', issueIds: [touched, other] },
      { store: storeWith([planted()]), model: wordy, threads: THREADS },
    );
    expect(out?.report.verdict).toBe('fail');
    expect(await statusOf(touched)).toBe('reopen');
    expect(await statusOf(other)).toBe('awaiting_release');
    const kept = await replayCheckOfRun(runId);
    expect(kept).toMatchObject({ verdict: 'fail', version: '9.9.9', reopened: [touched] });
    expect(kept?.reason).toContain('thread planted-thread');
    const shape = kept?.shape as { before: { replies: number }; after: Record<string, number> };
    expect(shape.after).toMatchObject({ replies: shape.before.replies, longestLines: 1 });
    // the move is the fail-reopen path's: a defect stall stands on the issue, the reason names the check
    const stalls = (await db.execute(
      sql`SELECT cause FROM stalls WHERE issue_id = ${touched}`,
    )) as unknown as { cause: string }[];
    expect(stalls.map((s) => s.cause)).toEqual(['defect']);
    const [reason] = (await db.execute(
      sql`SELECT reason FROM kernel_transitions WHERE entity = 'issue' AND entity_id = ${touched} AND to_status = 'reopen'`,
    )) as unknown as { reason: string | null }[];
    expect(reason?.reason).toContain('replay of the room agent');
  });

  it('a missing fixture keeps not_run by name and reopens nothing', async () => {
    const touched = await landed([ROOM_FILE]);
    const runId = randomUUID();
    const out = await replayOnShip(
      { projectId: w.projectId, runId, version: '9.9.10', issueIds: [touched] },
      { store: storeWith([]), model: wordy, threads: THREADS },
    );
    expect(out?.report.verdict).toBe('not_run');
    expect(await statusOf(touched)).toBe('awaiting_release');
    const kept = await replayCheckOfRun(runId);
    expect(kept?.verdict).toBe('not_run');
    expect(kept?.reason).toContain('planted-thread');
    expect(kept?.shape).toBeNull();
  });

  it('an issue still being built is told the failure and stays', async () => {
    const { id } = await issue(w, { createdAt: new Date(), status: 'in_progress' });
    expect(await reopenOnCheckFail({ issueId: id, what: 'the replay failed' })).toBe('stays');
    expect(await statusOf(id)).toBe('in_progress');
  });
});

describe('ISS-2287 c29: a release whose ship time holds microseconds is not its own next release', () => {
  it('reads no next release for the newest, and the later one for an earlier', async () => {
    const shipped = async (version: string, at: string) => {
      const [row] = (await db.execute(sql`
        INSERT INTO pipeline_runs (project_id, kind, status, started_at, release_version, release_released_at, metadata)
        VALUES (${w.projectId}, 'system', 'completed', now(), ${version}, ${at}::timestamptz, '{}'::jsonb)
        RETURNING id`)) as unknown as { id: string }[];
      return String(row?.id);
    };
    const first = await shipped('9.1.0', '2030-01-01T10:00:00.123456Z');
    // red before: the Date read back lost the microseconds, so the run was later than itself
    expect(await dbReplayStore.nextShippedAfter(first)).toBeNull();
    await shipped('9.1.1', '2030-01-01T11:00:00Z');
    expect((await dbReplayStore.nextShippedAfter(first))?.toISOString()).toBe(
      '2030-01-01T11:00:00.000Z',
    );
  });
});
