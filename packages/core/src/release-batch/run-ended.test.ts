import { describe, expect, it } from 'vitest';
import { NO_ABORT_RECORDED } from './abort-account.js';
import { runEnded } from './run-ended.js';

const stamp = (over: Record<string, unknown>) => ({
  abort: { id: 'a1', at: '2026-12-05T02:24:00.000Z', roster: 'released', ...over },
});
const run = (status: 'cancelled' | 'failed', metadata: Record<string, unknown>) => ({
  status,
  releasedAt: null,
  finishedAt: new Date('2026-12-05T02:30:00.000Z'),
  metadata,
});

// ISS-1616: sid-growth 0.49.0, 0.52.0, 0.54.0 read ended.reason blank though metadata.abort held who and why
describe('runEnded: an aborted run says why and who (ISS-1616)', () => {
  it('ended.reason carries the abort reason and ended.abortedBy who aborted', () => {
    const ended = runEnded(run('cancelled', stamp({ reason: 'no commit to cut', by: 'user-7' })));
    expect(ended?.reason, 'an aborted run read blank: ended.reason must be its abort.reason').toBe(
      'no commit to cut',
    );
    expect(ended?.abortedBy).toBe('user-7');
  });

  it('an abort recorded with no reason says so, never blank', () => {
    const ended = runEnded(run('cancelled', stamp({ reason: '', by: 'user-7' })));
    expect(ended?.reason).toMatch(/aborted with no reason recorded/);
  });

  it('a cancelled run with no abort on record says that by name', () => {
    const ended = runEnded(run('cancelled', {}));
    expect(ended?.reason).toBe(NO_ABORT_RECORDED);
    expect(ended?.abortedBy).toBeNull();
  });

  it('a run that failed without an abort keeps a null reason', () => {
    expect(runEnded(run('failed', {}))?.reason).toBeNull();
  });
});
