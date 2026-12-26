// @direct-test-of packages/core/src/support/receiver-facts.ts
// @direct-test-of packages/core/src/support/receiver-turn.ts
// ISS-2111 criteria 11, 12 and 14: what a receiver turn carries beside the messages. Core reads who wrote a message,
// which placed message it replies to and which rows nothing placed; it reads no meaning.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const h = vi.hoisted(() => ({
  owners: ['user-owner'] as string[],
  speakers: new Map<string, string>(),
  placed: [] as { external: string; node: string }[],
  unplaced: { conversation: 'c1', messages: [] as unknown[], limit: 100, capped: false },
  marked: new Set<string>(),
}));

const rowsChain = (): unknown => {
  const chain: Record<string, unknown> = {};
  for (const k of ['select', 'from', 'innerJoin', 'where']) chain[k] = () => chain;
  chain.orderBy = async () => h.placed;
  return chain;
};

vi.mock('../db/client.js', () => ({ db: rowsChain() }));
vi.mock('./room-incident-store.js', () => ({ incidentOwnersOf: async () => h.owners }));
vi.mock('./receiver-backlog.js', () => ({ markedOutOfBacklog: async () => h.marked }));
vi.mock('./thread.js', () => ({ roomAuth: async () => ({ namespace: 'ns' }) }));
vi.mock('../assistant/index.js', () => ({
  resolveSpeaker: async (s: { externalId: string }) => {
    const user = h.speakers.get(s.externalId);
    return user ? { linked: true, userId: user } : { linked: false };
  },
}));
vi.mock('../conversations/index.js', () => ({
  channelOf: async () => ({ id: 'c1' }),
  readUnplaced: async () => h.unplaced,
}));

const { BACKLOG_SHOWN, ownerMessageIds, placeFactsOf, placedRepliesOf, unplacedBacklog } =
  await import('./receiver-facts.js');

const room = { id: 'room', projectId: 'p1', rid: 'rid' } as unknown as RoomRow;
const msg = (id: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    role: 'user',
    authorUserId: null,
    authorKey: null,
    replyToExternalId: null,
    externalId: `ext-${id}`,
    ...over,
  }) as never;

beforeEach(() => {
  h.owners = ['user-owner'];
  h.speakers = new Map([['rc-owner', 'user-owner']]);
  h.placed = [];
  h.unplaced = { conversation: 'c1', messages: [], limit: 100, capped: false };
  h.marked = new Set();
});

describe('a ruling by the room’s owner reaches the turn as one to record (criterion 11)', () => {
  it('marks the owner’s message, by the account linked to the chat speaker, and no one else’s', async () => {
    const ids = await ownerMessageIds(room, [
      msg('a', { authorKey: 'rc-owner' }),
      msg('b', { authorKey: 'rc-member' }),
      msg('c', { authorUserId: 'user-owner' }),
      msg('d', { role: 'assistant', authorKey: 'rc-owner' }),
    ]);
    expect([...ids].sort()).toEqual(['a', 'c']);
  });

  it('teaches the decision beside the placing, naming the owner’s messages', async () => {
    const facts = await placeFactsOf(
      room,
      { conversation: 'c1', thread: 't' },
      [msg('a', { authorKey: 'rc-owner' })],
      new Set(['a']),
    );
    expect(facts.headOf(msg('a', { authorKey: 'rc-owner' }))).toEqual({ owner: true });
    expect(facts.lines.join('\n')).toMatch(
      /A ruling to record: 1 message\(s\).*record it as a decision/s,
    );
  });

  it('says nothing of rulings where no owner wrote', async () => {
    const facts = await placeFactsOf(
      room,
      { conversation: 'c1', thread: 't' },
      [msg('b', { authorKey: 'rc-member' })],
      new Set(['b']),
    );
    expect(facts.lines.join('\n')).not.toContain('A ruling to record');
  });
});

describe('a follow-up carries the point of the message it answers (criterion 12)', () => {
  it('marks each reply to a placed message with that message and its point, and the turn teaches attach, not a second root', async () => {
    h.placed = [{ external: 'ext-root', node: 'node-1' }];
    const replies = await placedRepliesOf('c1', [
      msg('f1', { replyToExternalId: 'ext-root' }),
      msg('f2', { replyToExternalId: 'ext-unplaced' }),
      msg('f3'),
    ]);
    expect([...replies]).toEqual([['f1', { message: 'ext-root', node: 'node-1' }]]);
    const facts = await placeFactsOf(
      room,
      { conversation: 'c1', thread: 't' },
      [msg('f1', { replyToExternalId: 'ext-root' })],
      new Set(['f1']),
    );
    expect(facts.headOf(msg('f1', { replyToExternalId: 'ext-root' }))).toEqual({
      repliesTo: { message: 'ext-root', node: 'node-1' },
    });
    expect(facts.lines.join('\n')).toContain('never open a second root');
  });
});

describe('the unplaced backlog reaches the turn with its cap declared (criterion 14)', () => {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `u${i}`,
      seq: i,
      at: `2026-12-1${i % 10}T00:00:00Z`,
    }));

  it('hands the oldest unplaced rows other than those placed now, at most ten', async () => {
    h.unplaced = { conversation: 'c1', messages: rows(30), limit: 100, capped: false };
    const b = await unplacedBacklog('c1', new Set(['u0']));
    expect(b.shown.map((m) => m.id)).toEqual(
      Array.from({ length: BACKLOG_SHOWN }, (_, i) => `u${i + 1}`),
    );
    expect(b.capped).toBe(false);
  });

  it('leaves out a message marked out of the backlog after its tries', async () => {
    h.unplaced = { conversation: 'c1', messages: rows(3), limit: 100, capped: false };
    h.marked = new Set(['u1']);
    const b = await unplacedBacklog('c1', new Set());
    expect(b.shown.map((m) => m.id)).toEqual(['u0', 'u2']);
  });

  it('declares the cap where the read hit it, in the turn’s own words', async () => {
    h.unplaced = { conversation: 'c1', messages: rows(100), limit: 100, capped: true };
    const facts = await placeFactsOf(room, { conversation: 'c1', thread: 't' }, [], new Set());
    expect(facts.lines.join('\n')).toMatch(/capped at 100.*lie beyond it/s);
  });

  it('says nothing where nothing is unplaced', async () => {
    const facts = await placeFactsOf(room, { conversation: 'c1', thread: 't' }, [], new Set());
    expect(facts.lines).toEqual([]);
  });
});
