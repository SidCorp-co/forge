import { describe, expect, it } from 'vitest';
import { withTargets } from './notification-targets.js';

/** @direct-test-of packages/core/src/automation/notification-targets.ts */

// ISS-1225 c8: epod fires 7694b461 and 678f34e6 recorded `notifications: 1` and no one it went to.
const note = (id: string) => ({
  id,
  type: 'schedule_report',
  title: 'Watch',
  createdAt: '2026-12-24T09:00:00.000Z',
  projectId: 'p',
});

describe('a fire’s notification names where it went', () => {
  it('names the person, the channel and whether it was read (delivered)', () => {
    const [n] = withTargets(
      [note('n1')],
      [
        {
          notificationId: 'n1',
          userId: 'u1',
          channel: 'bell',
          createdAt: new Date('2026-12-24T09:00:01.000Z'),
          readAt: null,
        },
      ],
      new Map([['u1', 'Chuong']]),
    );
    expect(n).toMatchObject({
      delivered: true,
      sentTo: [{ userId: 'u1', name: 'Chuong', channel: 'bell', readAt: null }],
    });
  });

  it('says it reached no one where no delivery carried it (the state does not lie)', () => {
    const [n] = withTargets([note('n1')], [], new Map());
    expect(n).toMatchObject({ delivered: false, sentTo: [] });
  });

  it('keeps each notification’s deliveries apart and falls back to the id for an unnamed person', () => {
    const rows = withTargets(
      [note('n1'), note('n2')],
      [
        {
          notificationId: 'n2',
          userId: 'u9',
          channel: 'toast',
          createdAt: new Date(0),
          readAt: new Date(5),
        },
      ],
      new Map(),
    );
    expect(rows[0]?.delivered).toBe(false);
    expect(rows[1]?.sentTo[0]).toMatchObject({ name: 'u9', readAt: new Date(5).toISOString() });
  });
});
