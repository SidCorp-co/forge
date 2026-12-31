// @direct-test-of packages/core/src/support/decision-venue.ts
// @direct-test-of packages/core/src/support/technical-channel.ts
// @direct-test-of packages/core/src/support/reminder-direct-venue.ts
// @direct-test-of packages/core/src/support/wait-reminder-post.ts
// ISS-2112 c5 (ISS-2395 c5): a door that would direct-message a person for a decision posts in the
// thread the project's `decisionVenue` names instead, and never opens the direct room.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const P = '6f0ee160-8432-4b84-98cf-956b6cd65a29';
const s = vi.hoisted(() => ({
  venue: null as null | { kind: 'thread'; rid: string; tmid: string } | { kind: 'dm' },
  opened: [] as string[],
  dmPosts: [] as string[],
  threadPosts: [] as { rid: string; thread: string; text: string }[],
  asks: [] as { thread: string; externalId: string; input: unknown }[],
  open: [] as unknown[],
}));
const own = { id: 'room-own', rid: 'R-own', projectId: P, kind: 'project' } as unknown as RoomRow;

vi.mock('../project-config/index.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readProjectDocument: async () => ({
    document: {
      technicalChannel: { kind: 'dm', user: 'u-alice' },
      ...(s.venue ? { decisionVenue: s.venue } : {}),
    },
  }),
}));
vi.mock('./grants.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  grantsOf: () => ({ owner: 'u-alice' }),
  supportConfigOf: async () => ({}),
}));
vi.mock('./rooms.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  heldRoomsOfProject: async () => [own],
}));
vi.mock('./project-thread.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  devRoomOf: async () => null,
  namedWorkingRoom: async () => null,
  projectThreadFor: async () => ({ ok: false, why: 'none' }),
  sharedRoomOf: async () => null,
  workingRoomOf: async () => null,
}));
vi.mock('../integrations/rocketchat/index.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  FIXED_REPLY_CONSTANT: 'fixed',
  directRoomFor: async (_a: unknown, id: string) => {
    s.opened.push(id);
    return { ok: true, rid: `D-${id}` };
  },
  openDirectRoom: async (_a: unknown, name: string) => {
    s.opened.push(name);
    return { ok: true, rid: `D-${name}` };
  },
  sendFixedReply: async (_to: unknown, text: string) => {
    s.dmPosts.push(text);
    return { messageId: 'm-dm' };
  },
}));
vi.mock('./thread.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  actingThread: async () => 'conv-1',
  projectSlugsOfRecordedThreads: async () => new Map(),
  roomAuth: async () => ({ auth: {}, namespace: 'chat.test' }),
  scrubbedForRoom: async (_r: unknown, text: string) => text,
  postInThread: async (i: { room: RoomRow; thread: string; text: string }) => {
    s.threadPosts.push({ rid: i.room.rid, thread: i.thread, text: i.text });
    return { messageId: 'm-thread', conversationId: 'conv-2', text: i.text };
  },
}));
vi.mock('./technical-turn.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  heldRaise: () => null,
  readTechnicalTurn: async () => ({ language: 'en', addressee: null, spoke: null, standing: null }),
}));
vi.mock('./screen.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  screenForThread: async (...a: unknown[]) => ({
    ok: true,
    value: { text: a[3] as string, proof: { kind: 'test' } },
  }),
}));
vi.mock('./store.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  insertAction: async (a: {
    tool?: string;
    thread: string;
    externalId: string;
    input: unknown;
  }) => {
    if (a.tool === 'venue_ask')
      s.asks.push({ thread: a.thread, externalId: a.externalId, input: a.input });
    return { id: 'a-1' };
  },
}));
vi.mock('./owner-consent.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ownerUsername: async () => 'alice',
}));
vi.mock('../projects/index.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  findProjectSlugs: async () => new Map(),
  orgSiblingProjects: async () => [],
  projectName: async () => 'Catalog',
}));
vi.mock('./wait-reminder-waits.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  projectWaits: async () => s.open,
}));

const { destinationOf, raiseTechnical } = await import('./technical-channel.js');
const { reminderDirectTo } = await import('./reminder-direct-venue.js');
const { reminderResult } = await import('./wait-reminder-post.js');
const { registerVenuePost } = await import('./venue-ask-record.js');

const THREAD = { kind: 'thread' as const, rid: 'R-own', tmid: 'T-decide' };

beforeEach(() => {
  s.venue = THREAD;
  s.opened = [];
  s.dmPosts = [];
  s.threadPosts = [];
  s.asks = [];
  s.open = [];
});

describe('a technical raise asking for a decision follows the decision venue', () => {
  it.each(['permission', 'approval', 'ask'] as const)(
    'posts a raised %s in the named thread, never a direct message',
    async (need) => {
      const out = await raiseTechnical(own, { thread: 'T-asker', need, text: 'May I deploy dev?' });
      expect(out).toMatchObject({ ok: true, value: { channel: 'thread', thread: 'T-decide' } });
      expect(s.threadPosts).toEqual([
        { rid: 'R-own', thread: 'T-decide', text: 'May I deploy dev?' },
      ]);
      expect(s.opened).toEqual([]);
      expect(s.dmPosts).toEqual([]);
    },
  );

  it('keeps a finding, which asks nobody to decide, on the direct message the project names', async () => {
    await raiseTechnical(own, { thread: 'T-asker', need: 'finding', text: 'The DNS moved.' });
    expect(s.threadPosts).toEqual([]);
    expect(s.dmPosts).toHaveLength(1);
  });

  it('keeps the direct message where the project names none, or names a direct message', async () => {
    for (const venue of [null, { kind: 'dm' as const }]) {
      s.venue = venue;
      s.opened = [];
      expect(await destinationOf(own, '/need', P, true)).toMatchObject({
        ok: true,
        value: { kind: 'dm' },
      });
      expect(s.opened).toEqual(['u-alice']);
    }
  });

  it('refuses by name a venue naming a room the project does not bind, opening nothing', async () => {
    s.venue = { kind: 'thread', rid: 'R-gone', tmid: 'T-1' };
    const out = await destinationOf(own, '/need', P, true);
    expect(out).toMatchObject({ ok: false });
    expect(JSON.stringify(out)).toContain('R-gone');
    expect(s.opened).toEqual([]);
  });
});

describe("the morning reminder's own message and its direct messages follow the decision venue", () => {
  const firing = { projectId: P, slug: 'catalog', route: 'dm', waits: [] } as never;

  it('posts the reminder written for a direct message in the named thread', async () => {
    const out = await reminderResult(own, 'check-1', firing, 'Two decisions wait on you.');
    expect(out).toMatchObject({ ok: true, value: { posted: 'm-thread' } });
    expect(s.threadPosts.map((p) => [p.rid, p.thread])).toEqual([['R-own', 'T-decide']]);
    expect(s.opened).toEqual([]);
    expect(s.dmPosts).toEqual([]);
  });

  it('sends a direct message to an owner outside the thread to the named thread, mentioning them', async () => {
    const at = await reminderDirectTo(own, P, { mention: 'tuyen', chatIds: ['u-tuyen'] }, 'tuyen');
    expect(at).toMatchObject({
      ok: true,
      value: { dest: { kind: 'thread', thread: 'T-decide' }, mention: 'tuyen' },
    });
    expect(s.opened).toEqual([]);
    s.venue = null;
    expect(await reminderDirectTo(own, P, { mention: 'tuyen' }, 'tuyen')).toMatchObject({
      ok: true,
      value: { dest: { kind: 'dm', rid: 'D-tuyen' }, mention: null },
    });
  });
});

// ISS-2395 c5: each post a door makes there is recorded with what it asks, so the reply is recorded on it
describe('each door records what its post in the decision thread asks', () => {
  const Q = '3f1c2b9e-1d2a-4c3b-8e4f-5a6b7c8d9e0f';
  const waits = [
    { id: `question:${Q}`, link: 'https://forge.test/q1' },
    { id: 'case:9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b', link: 'https://forge.test/c1' },
  ];

  it('a raise records the question or case it carries, and only where it went to the decision thread', async () => {
    await raiseTechnical(own, {
      thread: 'T-asker',
      need: 'approval',
      text: 'May I deploy dev?',
      about: { question: Q },
    });
    expect(s.asks).toEqual([
      {
        thread: 'T-decide',
        externalId: 'm-thread',
        input: { items: [{ kind: 'question', id: Q }] },
      },
    ]);
    s.asks = [];
    await raiseTechnical(own, { thread: 'T-asker', need: 'approval', text: 'May I deploy dev?' });
    s.venue = null;
    await raiseTechnical(own, {
      thread: 'T-asker',
      need: 'approval',
      text: 'May I deploy dev?',
      about: { question: Q },
    });
    expect(s.asks).toEqual([]);
  });

  it("the reminder's post records the waits whose page it links", async () => {
    const firing = { projectId: P, slug: 'catalog', route: 'dm', waits } as never;
    s.open = waits;
    await reminderResult(
      own,
      'check-2',
      firing,
      'One waits on you: [the print rule](https://forge.test/q1).',
    );
    expect(s.asks).toEqual([
      {
        thread: 'T-decide',
        externalId: 'm-thread',
        input: { items: [{ kind: 'question', id: Q }] },
      },
    ]);
  });

  it("the reminder's direct message, sent to the thread, records the waits it links; sent as a direct message, none", async () => {
    const at = await reminderDirectTo(own, P, { mention: 'tuyen' }, 'tuyen');
    if (!at.ok) throw new Error('no destination');
    await registerVenuePost(
      at.value.dest,
      'm-direct',
      'Two things wait on you: [one](https://forge.test/q1) [and](https://forge.test/c1)',
      waits,
    );
    expect(s.asks).toEqual([
      {
        thread: 'T-decide',
        externalId: 'm-direct',
        input: {
          items: [
            { kind: 'question', id: Q },
            { kind: 'case', id: waits[1]?.id.slice(5) },
          ],
        },
      },
    ]);
    s.venue = null;
    s.asks = [];
    const dm = await reminderDirectTo(own, P, { mention: 'tuyen' }, 'tuyen');
    if (!dm.ok) throw new Error('no destination');
    await registerVenuePost(
      dm.value.dest,
      'm-dm',
      'One thing waits on you: [this](https://forge.test/q1)',
      waits,
    );
    expect(s.asks).toEqual([]);
  });
});
