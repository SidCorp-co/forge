import { beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = new Date('2026-12-24T09:00:10Z');
let rows: Array<Record<string, unknown>> = [];
let executes = 0;
const transaction = vi.fn(async () => true);

vi.mock('../db/client.js', () => ({
  // the silent-session query first, the expired-review-run query second (empty)
  db: { execute: vi.fn(async () => (executes++ % 2 === 0 ? rows : [])), transaction },
}));
vi.mock('../agent-sessions/index.js', () => ({ transitionSessions: vi.fn() }));
vi.mock('../issues/index.js', () => ({ sweepEndedIssueLeases: vi.fn(async () => 0) }));
vi.mock('../pipeline/index.js', () => ({
  closeRunIfOneShotInTx: vi.fn(),
  lockRunForClose: vi.fn(),
}));

const row = (beatAgoMs: number, deviceSeenAgoMs: number | null) => ({
  id: 's1',
  pipeline_run_id: 'r1',
  issue_keys: ['ISS-1'],
  db_now: NOW,
  last_beat_at: new Date(NOW.getTime() - beatAgoMs),
  device_seen_at: deviceSeenAgoMs === null ? null : new Date(NOW.getTime() - deviceSeenAgoMs),
});
const MIN = 60_000;

describe('reapDeadRunSessions (ISS-2161)', () => {
  beforeEach(() => {
    transaction.mockClear();
    executes = 0;
  });

  it('leaves a run session alone when its beat is past the reap window but its device heartbeats', async () => {
    rows = [row(11 * MIN, 15_000)];
    const { reapDeadRunSessions } = await import('./run-session-reaper.js');
    const reaped = await reapDeadRunSessions();
    expect(reaped).toEqual([]);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('still fails a silent session whose device has gone quiet too', async () => {
    rows = [row(11 * MIN, 5 * MIN)];
    const { reapDeadRunSessions } = await import('./run-session-reaper.js');
    const reaped = await reapDeadRunSessions();
    expect(reaped).toHaveLength(1);
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('still fails a session silent past the deferral ceiling though its device lives', async () => {
    rows = [row(61 * MIN, 15_000)];
    const { reapDeadRunSessions } = await import('./run-session-reaper.js');
    expect(await reapDeadRunSessions()).toHaveLength(1);
  });

  it('fails a silent session with no device on record', async () => {
    rows = [row(11 * MIN, null)];
    const { reapDeadRunSessions } = await import('./run-session-reaper.js');
    expect(await reapDeadRunSessions()).toHaveLength(1);
  });
});
