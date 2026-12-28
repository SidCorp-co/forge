// @direct-test-of packages/core/src/support/ops-reads.ts
// @direct-test-of packages/core/src/support/release-record-asked.ts
// ISS-2092 c17 (FB-1699): Orvio 1.0.2 went public on Play outside Forge, no release row held it, and a room
// voice read the missing row as unreleased. A releases read that finds no row for the app or version asked
// about hands the agent "unknown, no record", never a silence it can read as unreleased.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({
  readers: 'team' as 'team' | 'users',
  releases: [] as Record<string, unknown>[],
  tracks: [] as Record<string, unknown>[],
}));

vi.mock('./grants.js', () => ({ readersOf: async () => world.readers }));
vi.mock('./ops-scope.js', () => ({
  projectInScope: async () => ({ ok: true, value: { id: 'p1', slug: 'orvio' } }),
}));
vi.mock('../release-batch/index.js', () => ({
  holdsAnAct: () => false,
  listReleases: async () => ({ releases: world.releases }),
}));
vi.mock('../store-tracks/index.js', () => ({ listStoreTracks: async () => world.tracks }));

import { releasesRead } from './ops-reads.js';

const room = { id: 'r1', projectId: 'p1' } as unknown as RoomRow;
const SERVER_RELEASE = {
  version: '0.9.0',
  state: 'shipped',
  current: true,
  name: null,
  issueCount: 3,
};
const ORVIO_PRODUCTION = {
  app: 'Orvio',
  store: 'play',
  track: 'production',
  version: '1.0.2',
  build: '6',
  rollout: 100,
  since: '2026-12-14T16:13:00.000Z',
  note: null,
  public: true,
  writtenVia: 'master',
  updatedAt: '2026-12-28T10:00:00.000Z',
};

async function read(asked?: { app?: string; version?: string }) {
  const out = await releasesRead(room, 'orvio', asked);
  if (!out.ok) throw new Error(JSON.stringify(out.refusals));
  return out.value as Record<string, unknown> & {
    asked?: { recorded: boolean; state?: string; say?: string };
    unrecorded: string;
  };
}

beforeEach(() => {
  world.readers = 'team';
  world.releases = [SERVER_RELEASE];
  world.tracks = [];
});

describe('a state no Forge record proves is handed as unknown, never unreleased (ISS-2092 c17, FB-1699)', () => {
  it('planted no-row case: Orvio 1.0.2 asked, no release row and no store track: unknown, no record', async () => {
    const out = await read({ app: 'Orvio', version: '1.0.2' });
    expect(out.asked).toMatchObject({ recorded: false, state: 'unknown' });
    expect(out.asked?.say).toMatch(/unknown, never unreleased/);
    expect(out.asked?.say).toMatch(/the store through the project binding, the served version/);
    expect(out.asked?.say).toMatch(/name where you read it/);
  });

  it('every releases read says what is listed nowhere is unknown, asked or not', async () => {
    const out = await read();
    expect(out).not.toHaveProperty('asked');
    expect(out.unrecorded).toMatch(/in neither releases nor storeTracks/);
    expect(out.unrecorded).toMatch(/unknown, never unreleased/);
  });

  it('a store track on the app and version is a record: recorded, with the track', async () => {
    world.tracks = [ORVIO_PRODUCTION];
    const out = await read({ app: 'orvio', version: 'v1.0.2' });
    expect(out.asked).toMatchObject({
      recorded: true,
      storeTracks: [{ app: 'Orvio', track: 'production', version: '1.0.2', public: true }],
    });
  });

  it('a release row of the version is a record, past the ten a read shows', async () => {
    world.releases = [
      ...Array.from({ length: 12 }, (_, i) => ({ ...SERVER_RELEASE, version: `0.9.${i + 1}` })),
      { ...SERVER_RELEASE, version: '1.0.2', current: false },
    ];
    const out = await read({ version: '1.0.2' });
    expect(out.asked).toMatchObject({
      recorded: true,
      releases: [{ version: '1.0.2', state: 'shipped' }],
    });
  });

  it('the app recorded on another version is still no record of the one asked', async () => {
    world.tracks = [ORVIO_PRODUCTION];
    const out = await read({ app: 'Orvio', version: '1.0.3' });
    expect(out.asked).toMatchObject({ recorded: false, state: 'unknown' });
  });

  it("a users' room hears unknown in a person's terms, with no version, record or ledger", async () => {
    world.readers = 'users';
    const out = await read({ app: 'Orvio', version: '1.0.2' });
    expect(out.asked).toMatchObject({ recorded: false, state: 'unknown' });
    expect(out.asked?.say).toMatch(/never that it is not out/);
    expect(out.asked?.say).not.toMatch(/record|ledger|release/i);
    expect(JSON.stringify(out.asked)).not.toContain('1.0.2');
  });
});
