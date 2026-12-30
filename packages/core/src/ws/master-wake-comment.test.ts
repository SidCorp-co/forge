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

describe('the master wake for an issue comment (ISS-56)', () => {
  beforeAll(() => registerMasterWakeSubscribers());
  beforeEach(() => {
    published.length = 0;
  });

  const created = (owesReply: boolean) => ({
    issueId: 'i1',
    projectId: 'p1',
    actor: { type: 'user' as const, id: 'u1', agency: 'human' as const },
    authored: 'human' as const,
    owesReply,
    commentId: 'c1',
    body: 'x',
  });

  it('wakes every box for a comment owed a reply, naming it', async () => {
    await consumerOf('comment.created', 'master-wake')?.handle(created(true), {} as never);
    expect(published).toEqual([
      {
        room: 'device:box-1',
        frame: {
          event: 'master.wake',
          data: { projectId: 'p1', source: 'comment', issueId: 'i1', commentId: 'c1' },
        },
      },
    ]);
  });

  it("wakes nothing for a person's comment owed no reply", async () => {
    await consumerOf('comment.created', 'master-wake')?.handle(created(false), {} as never);
    expect(published).toEqual([]);
  });
});
