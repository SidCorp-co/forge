/**
 * ISS-1717 c24 (ISS-1607): a room agent reads and searches its own project's bound rooms and cases;
 * another project's group or records, and the operations room, are refused by name.
 *
 * @direct-test-of packages/core/src/support/room-search.ts
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({
  rooms: [] as { id: string; rid: string; kind: string; projectId: string }[],
  named: { id: 'home', slug: 'catalog' } as { id: string; slug: string },
  queried: 0,
  hits: [] as Record<string, unknown>[],
}));

vi.mock('./store.js', () => ({
  roomsOfProject: async (projectId: string) => world.rooms.filter((r) => r.projectId === projectId),
}));
vi.mock('./ops-scope.js', () => ({
  namedProject: async (_room: RoomRow, slug?: string) =>
    slug === undefined || slug === world.named.slug
      ? { ok: true, value: world.named }
      : { ok: true, value: { id: `id-of-${slug}`, slug } },
}));
vi.mock('./thread.js', () => ({ scrubbedForRoom: async (_r: RoomRow, t: string) => `[s]${t}` }));
vi.mock('./room-read-words.js', () => ({ titleWords: (t: string) => t }));
vi.mock('../db/client.js', () => ({
  db: {
    execute: async () => {
      world.queried += 1;
      return world.hits;
    },
  },
}));

const { readableRoomOnRid, searchProjectRecords } = await import('./room-search.js');

const room = (id: string, rid: string, kind: string, projectId = 'home') =>
  ({ id, rid, kind, projectId }) as unknown as RoomRow;
const here = room('r-users', 'G-users', 'users');

beforeEach(() => {
  world.queried = 0;
  world.hits = [];
  world.rooms = [
    { id: 'r-users', rid: 'G-users', kind: 'users', projectId: 'home' },
    { id: 'r-agent', rid: 'G-agent', kind: 'agent', projectId: 'home' },
    { id: 'r-ops', rid: 'G-ops', kind: 'operations', projectId: 'home' },
    { id: 'r-other', rid: 'G-other', kind: 'users', projectId: 'other' },
  ];
});

describe('readableRoomOnRid', () => {
  it("reads a sibling group of the room's own project", async () => {
    const out = await readableRoomOnRid(here, 'G-agent');
    expect(out.ok && out.value.id).toBe('r-agent');
  });

  it("refuses another project's group by name, listing only the project's own groups", async () => {
    const out = await readableRoomOnRid(here, 'G-other');
    expect(out.ok).toBe(false);
    const said = JSON.stringify(out);
    expect(said).toContain('OPS_OUT_OF_SCOPE');
    expect(said).toContain('G-users, G-agent');
    expect(said).not.toContain('G-other,');
  });

  it("refuses the project's operations room to a users' room", async () => {
    const out = await readableRoomOnRid(here, 'G-ops');
    expect(JSON.stringify(out)).toContain('OPS_OUT_OF_SCOPE');
  });
});

describe('searchProjectRecords', () => {
  it('refuses another project by name and reads nothing', async () => {
    for (const where of ['rooms', 'cases'] as const) {
      const out = await searchProjectRecords(here, where, 'printer down', 'shipping');
      expect(out.ok).toBe(false);
      expect(JSON.stringify(out)).toContain('OPS_OUT_OF_SCOPE');
      expect(JSON.stringify(out)).toContain('shipping is another project');
    }
    expect(world.queried).toBe(0);
  });

  it("answers its own project's room hits, each excerpt scrubbed and citing the group and thread", async () => {
    world.hits = [
      {
        rid: 'G-agent',
        thread: 'T1',
        role: 'user',
        author_label: 'bob',
        content: 'the printer is down again',
        created_at: '2026-12-26T01:00:00Z',
      },
    ];
    const out = await searchProjectRecords(here, 'rooms', 'printer');
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(out.ok && out.value).toEqual([
      expect.objectContaining({
        cite: 'room:G-agent thread:T1',
        excerpt: '[s]the printer is down again',
      }),
    ]);
  });
});
