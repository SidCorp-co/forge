import { OUTBOX_CONSUMERS } from '@forge/contracts/outbox-consumers';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const published = vi.hoisted(() => [] as { room: string; frame: unknown }[]);

vi.mock('../db/client.js', () => ({
  db: {
    selectDistinct: () => ({ from: () => ({ where: async () => [{ deviceId: 'box-1' }] }) }),
  },
}));
vi.mock('../lib/rooms.js', () => ({
  deviceRoom: (id: string) => `device:${id}`,
  roomManager: {
    publish: (room: string, frame: unknown) => {
      published.push({ room, frame });
      return 1;
    },
  },
}));

const { consumerOf } = await import('../outbox/consumers.js');
const { registerMasterWakeSubscribers } = await import('./master-wake.js');

// @direct-test-of packages/core/src/ws/master-wake.ts
// ISS-1536 phase 3 (REQ-110): a case that waits on a master, or whose follow-up time came for it,
// wakes that master's boxes under the source the runner already reads, naming the case.
describe('a case holding a master seat: the master wake', () => {
  beforeAll(() => registerMasterWakeSubscribers());
  beforeEach(() => {
    published.length = 0;
  });
  const wake = (seat: { role: string; projectId: string }, why: 'waiting' | 'follow_up') =>
    consumerOf('case.seatWoken', 'master-wake')?.handle(
      { caseId: 'c1', projectId: 'p1', seat, why },
      {} as never,
    );

  it('is declared on the outbox for the master wake', () => {
    expect(OUTBOX_CONSUMERS['case.seatWoken']).toEqual(['master-wake']);
  });

  it("wakes the waited-on master's boxes under 'agent_ask', naming the case", async () => {
    await wake({ role: 'master', projectId: 'p1' }, 'waiting');
    expect(published).toEqual([
      {
        room: 'device:box-1',
        frame: {
          event: 'master.wake',
          data: { projectId: 'p1', source: 'agent_ask', caseId: 'c1', why: 'waiting' },
        },
      },
    ]);
  });

  it("wakes the peer project's master, not the case's own, for a peer seat", async () => {
    await wake({ role: 'peer_master', projectId: 'p2' }, 'follow_up');
    expect(published).toMatchObject([{ frame: { data: { projectId: 'p2', why: 'follow_up' } } }]);
  });

  it('wakes no pane for the owner or the room agent', async () => {
    await wake({ role: 'owner', projectId: 'p1' }, 'waiting');
    await wake({ role: 'room_agent', projectId: 'p1' }, 'follow_up');
    expect(published).toEqual([]);
  });
});
