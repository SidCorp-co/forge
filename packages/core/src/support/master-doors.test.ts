// @direct-test-of packages/core/src/support/access.ts

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({
  rooms: [] as { rid: string; voiced: boolean }[],
}));

vi.mock('./store.js', () => ({
  roomsOfPrincipal: async () => [],
  roomsOfProject: async () => world.rooms,
}));
vi.mock('./master-voice.js', () => ({
  masterVoiceOf: async (room: { voiced: boolean }) => (room.voiced ? { projects: [] } : null),
}));
vi.mock('../agent-sessions/index.js', () => ({ boxSessionOfToken: async () => null }));

const master = { userId: 'u', tokenId: 't', projectId: 'p' };

async function refusalOf(hint: { rid?: string } = {}): Promise<string> {
  const { sessionCaller } = await import('./access.js');
  try {
    await sessionCaller(master, hint);
  } catch (e) {
    return JSON.stringify(e instanceof Error ? e.message : e) + JSON.stringify(e);
  }
  throw new Error('the master credential was admitted');
}

describe('the room-session refusal names the master door the room accepts (ISS-2049)', () => {
  beforeAll(async () => {
    await import('./access.js');
  }, 60_000);
  beforeEach(() => {
    world.rooms = [];
  });

  it('a converted room is sent to master-posts, and master-tells is not named as the way in', async () => {
    world.rooms = [{ rid: 'G1', voiced: true }];
    const text = await refusalOf({ rid: 'G1' });
    expect(text).toContain('SUPPORT_NOT_THE_ROOM_SESSION');
    expect(text).toContain('master-posts');
    expect(text).not.toContain('master-tells');
  });

  it('another room is sent to master-tells, and master-posts is not named', async () => {
    world.rooms = [{ rid: 'G2', voiced: false }];
    const text = await refusalOf({ rid: 'G2' });
    expect(text).toContain('master-tells');
    // the thread read (ISS-2149) lives under master-posts/threads; it is no post door
    expect(text).not.toContain('POST /api/projects/:id/support/master-posts');
  });

  it('a room not named in a project of both kinds names each door with the room it serves', async () => {
    world.rooms = [
      { rid: 'G1', voiced: true },
      { rid: 'G2', voiced: false },
    ];
    const text = await refusalOf();
    expect(text).toContain('master-posts');
    expect(text).toContain('master-tells');
  });

  it('the room named picks its own state in a project of both kinds', async () => {
    world.rooms = [
      { rid: 'G1', voiced: true },
      { rid: 'G2', voiced: false },
    ];
    const text = await refusalOf({ rid: 'G1' });
    expect(text).toContain('master-posts');
    expect(text).not.toContain('master-tells');
  });

  it('keeps the doors that answer a question and raise a need in every state', async () => {
    world.rooms = [{ rid: 'G1', voiced: true }];
    const text = await refusalOf({ rid: 'G1' });
    expect(text).toContain('/api/questions/<id>/answer');
    expect(text).toContain('technical-needs');
  });

  it('a converted room refusal names the door that runs a declared act, a relayed one does not (ISS-2091)', async () => {
    world.rooms = [{ rid: 'G1', voiced: true }];
    const converted = await refusalOf({ rid: 'G1' });
    expect(converted).toContain('master-fixes');
    expect(converted).toContain('master-fixes/agree');
    world.rooms = [{ rid: 'G2', voiced: false }];
    expect(await refusalOf({ rid: 'G2' })).not.toContain('master-fixes');
  });
});
