/**
 * ISS-1489: a room's release read never teaches an admin or a permission as the thing a go waits on.
 * The hold a room reads (`releasesRead`) says, for every shape of who decides, that a declared
 * decider's or the owner's plain go is recorded at once with support.release_decision, and otherwise
 * who decides, by name as people; it never carries the steward's `a project admin grants it` dead end
 * (which the web and the master still read) nor routes the go through support.record.
 *
 * @direct-test-of packages/core/src/support/ops-release-holds.ts
 * @direct-test-of packages/core/src/support/ops-reads.ts
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({
  readers: 'team' as 'team' | 'users',
  release: {} as Record<string, unknown>,
  taker: {} as Record<string, unknown>,
  rulings: [] as { member: string; acts: string[] }[],
  tracks: [] as Record<string, unknown>[],
}));

vi.mock('./grants.js', () => ({ readersOf: async () => world.readers }));
vi.mock('./ops-scope.js', () => ({
  projectInScope: async () => ({ ok: true, value: { id: 'p1', slug: 'sidpeak' } }),
}));
vi.mock('../knowledge/index.js', () => ({ rulingDecidersOf: async () => world.rulings }));
vi.mock('../release-batch/index.js', () => ({
  holdsAnAct: () => true,
  listReleases: async () => ({
    releases: [{ version: '0.22.0', state: 'cut', current: false, name: null, issueCount: 2 }],
  }),
  readRelease: async () => world.release,
}));
vi.mock('../store-tracks/index.js', () => ({ listStoreTracks: async () => world.tracks }));
vi.mock('../steward/index.js', async (orig) => ({
  ...(await orig<typeof import('../steward/index.js')>()),
  heldStewardOf: async () => null,
  releaseTakerOf: async () => world.taker,
}));

import { releasesRead } from './ops-reads.js';

/** What the steward's reading says for nobody holding the approval: the text the web and the master read. */
const STEWARD_DEAD_END =
  'nobody on this project holds releases.approve, so no one can take the release approval; a project admin grants it';

/** The dead ends a room must never read beside a go: an admin to grant, an account owed, the go routed round the door. */
const DEAD_END =
  /a project admin grants|grants it|no one can take|no account on the project holds|never approve or decide|(?:approve|decide)\b[^;:]*\bin Forge|record that on this project with support\.record, never/i;

const act = { key: 'standing.act.approveReleaseV', vars: { version: '0.22.0' } };
const said = (key: string) => ({ key, vars: {} });
const APPROVE = { permission: 'releases.approve', what: 'release approval', door: 'NOTIFY' };

function page(over: Record<string, unknown> = {}) {
  return {
    at: '2026-11-28T08:00:00.000Z',
    state: 'cut',
    approvalRequired: true,
    approval: null,
    draftApproval: null,
    approvers: [],
    gates: [],
    contents: [],
    waitingOn: {
      kind: 'person',
      says: { who: said('standing.who.admins'), act, rule: said('standing.rule.approve') },
    },
    ...over,
  };
}

function relayed(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.flatMap(relayed);
  return v && typeof v === 'object' ? Object.values(v).flatMap(relayed) : [];
}

async function hold() {
  const out = await releasesRead({ id: 'r1', projectId: 'p1' } as unknown as RoomRow, 'sidpeak');
  if (!out.ok) throw new Error(JSON.stringify(out.refusals));
  const [release] = (out.value as { releases: { holds: { approval: string; next: string } }[] })
    .releases;
  return { holds: release?.holds as { approval: string; next: string }, all: relayed(out.value) };
}

beforeEach(() => {
  world.readers = 'team';
  world.rulings = [];
  world.release = page();
  world.taker = { to: 'nobody', act: APPROVE, why: STEWARD_DEAD_END, unread: [] };
  world.tracks = [];
});

describe('the dead-end guard reads the old text', () => {
  it.each([
    STEWARD_DEAD_END,
    'ask Lan to approve 0.22.0 in Forge; mention only the one the channel lists for it',
    'nobody can approve 0.22.0 yet: if the person wants it moved, record that on this project with support.record, never approve or decide it yourself',
  ])('flags: %s', (old) => expect(old).toMatch(DEAD_END));
});

describe("a room's release hold teaches the go, never an admin's grant (ISS-1489)", () => {
  it('a decider declared by chat name only: their plain go is recorded at once, no account owed', async () => {
    world.rulings = [{ member: 'Tuyen', acts: ['release'] }];
    const { holds, all } = await hold();
    expect(holds.next).toContain('support.release_decision');
    expect(holds.next).toContain('Tuyen');
    expect(holds.approval).toContain('support.release_decision');
    for (const text of all) expect(text).not.toMatch(DEAD_END);
  });

  it('a decider with an account: named as a person, the go recorded the same way', async () => {
    world.release = page({ approvers: [{ name: 'Lan' }] });
    world.taker = { to: 'holders', act: APPROVE, holders: [{ name: 'Lan' }], unread: [] };
    const { holds, all } = await hold();
    expect(holds.next).toContain('support.release_decision');
    expect(holds.next).toContain('Lan');
    for (const text of all) expect(text).not.toMatch(DEAD_END);
  });

  it('nobody declared: the owner decides, said plainly, with no admin to wait for', async () => {
    const { holds, all } = await hold();
    expect(holds.next).toContain('support.release_decision');
    expect(holds.next).toContain('the owner decides it');
    expect(holds.next).not.toContain('support.record');
    expect(holds.approval).not.toContain('support.record');
    for (const text of all) expect(text).not.toMatch(DEAD_END);
  });

  it('a release already approved: says by whom, and routes nothing', async () => {
    world.release = page({
      approval: {
        decision: 'approved',
        decidedBy: { name: 'Lan' },
        decidedAt: '2026-11-28T09:00:00.000Z',
      },
    });
    world.taker = { to: 'system' };
    const { holds, all } = await hold();
    expect(holds.approval).toBe('approved by Lan at 2026-11-28T09:00:00.000Z');
    for (const text of all) expect(text).not.toMatch(DEAD_END);
  });

  it('only the production deploy confirm left: the go was given, nobody is asked again', async () => {
    world.rulings = [{ member: 'Tuyen', acts: ['release'] }];
    world.release = page({
      approval: {
        decision: 'approved',
        decidedBy: { name: 'Tuyen' },
        decidedAt: '2026-11-28T09:00:00.000Z',
      },
      waitingOn: {
        kind: 'person',
        says: {
          who: said('standing.who.admins'),
          act: { key: 'standing.act.confirmProdDeploy', vars: { v: '0.22.0' } },
          rule: said('standing.rule.confirm'),
        },
      },
    });
    world.taker = {
      to: 'holders',
      act: { permission: 'project.admin', what: 'release setup', door: 'NOTIFY' },
      holders: [{ name: 'Lan' }],
      unread: [],
    };
    const { holds, all } = await hold();
    expect(holds.next).toContain('nobody is asked for a go again');
    expect(holds.next).toContain('their go is recorded');
    expect(holds.next).toContain('owner_forge_act');
    expect(holds.next).not.toContain('say so as people');
    expect(holds.next).not.toContain('support.record');
    for (const text of all) expect(text).not.toMatch(DEAD_END);
  });
});

// ISS-1534 (two more 918 hits): a users' room's releases answer carried a version number and a list of
// versions read from the ledger; the source was this answer. It gives a users' room no version number.
describe("a users' room's releases answer carries no version number (ISS-1534)", () => {
  it('planted: a team room reads the version, a users room reads the order and no number', async () => {
    world.readers = 'team';
    const team = await releasesRead({ id: 'r1', projectId: 'p1' } as unknown as RoomRow, 'sidpeak');
    expect(JSON.stringify(team)).toContain('0.22.0');
    world.readers = 'users';
    const users = await releasesRead(
      { id: 'r1', projectId: 'p1' } as unknown as RoomRow,
      'sidpeak',
    );
    if (!users.ok) throw new Error(JSON.stringify(users.refusals));
    const text = relayed(users.value).join(' ');
    expect(text, 'USERS_ROOM_VERSION: a version number reached a users room').not.toMatch(
      /\d+\.\d+\.\d+/,
    );
    expect(JSON.stringify(users.value)).toContain('"order":"latest"');
    expect(JSON.stringify(users.value)).not.toContain('"version"');
    expect(JSON.stringify(users.value)).toContain('never a version number');
  });
  it('planted: its hold carries no wait time, no count and no criteria-judged wording, and the room is told to give the outcome', async () => {
    world.readers = 'users';
    world.release = page({
      contents: [
        {
          issues: [
            { key: 'ISS-1', title: 'one', proof: 'open' },
            { key: 'ISS-2', title: 'two', proof: 'unproven' },
          ],
        },
      ],
      gates: [
        {
          kind: 'blocker',
          says: { sentence: said('standing.act.judgeCriteria') },
          issues: ['ISS-1'],
          owner: {
            says: { who: said('standing.who.admins'), act: said('standing.act.judgeCriteria') },
          },
        },
      ],
    });
    world.taker = { to: 'master', act: APPROVE, why: '', unread: [] };
    const users = await releasesRead(
      { id: 'r1', projectId: 'p1' } as unknown as RoomRow,
      'sidpeak',
    );
    if (!users.ok) throw new Error(JSON.stringify(users.refusals));
    const text = relayed(users.value).join(' ');
    expect(
      text,
      'USERS_ROOM_RELEASE_PROCESS: a wait time, a version or a criteria count reached a users room',
    ).not.toMatch(
      /\d+\s+(minutes?|hours?|days?)|\d+\.\d+\.\d+|\bsince\b|not (all )?judged yet|still owed judged|ISS-\d+|issueCount/i,
    );
    expect(JSON.stringify(users.value)).toContain('"outcome":"not live yet"');
    world.readers = 'team';
    const team = await releasesRead({ id: 'r1', projectId: 'p1' } as unknown as RoomRow, 'sidpeak');
    expect(JSON.stringify(team)).toMatch(/\d+ days?/);
  });
});

describe('a releases answer carries the store tracks beside the releases, FB-1700 (ISS-2341)', () => {
  const ORVIO_PRODUCTION = {
    app: 'Orvio',
    store: 'play',
    track: 'production',
    version: '1.0.2',
    build: '6',
    rollout: 100,
    since: '2026-12-14T16:13:00.000Z',
    note: 'promoted in the Play Console by the owner',
    public: true,
    writtenVia: 'room',
    updatedAt: '2026-12-28T10:00:00.000Z',
  };
  const room = { id: 'r1', projectId: 'p1' } as unknown as RoomRow;

  it('planted: a team room reads Orvio 1.0.2 public on Play production, and is told not to ask its promotion', async () => {
    world.tracks = [ORVIO_PRODUCTION];
    const out = await releasesRead(room, 'sidpeak');
    if (!out.ok) throw new Error(JSON.stringify(out.refusals));
    expect(out.value).toMatchObject({
      storeTracks: [{ app: 'Orvio', track: 'production', version: '1.0.2', public: true }],
    });
    expect((out.value as { storeSay: string }).storeSay).toMatch(
      /never call it unreleased or ask for its promotion/,
    );
  });

  it("a users' room reads the app on its public track with no version or build", async () => {
    world.tracks = [ORVIO_PRODUCTION];
    world.readers = 'users';
    const out = await releasesRead(room, 'sidpeak');
    if (!out.ok) throw new Error(JSON.stringify(out.refusals));
    expect(out.value).toMatchObject({ storeTracks: [{ app: 'Orvio', public: true }] });
    expect(JSON.stringify(out.value)).not.toContain('1.0.2');
  });

  it('carries no store tracks where the project records none', async () => {
    const out = await releasesRead(room, 'sidpeak');
    if (!out.ok) throw new Error(JSON.stringify(out.refusals));
    expect(out.value).not.toHaveProperty('storeTracks');
  });
});
