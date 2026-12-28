import type { SupportRoomConfig } from '@forge/contracts/support';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/client.js', () => ({ db: {} }));
const holdersOf = vi.fn();
vi.mock('../permissions/index.js', () => ({ holdersOf }));
const rulingDecidersOf = vi.fn();
vi.mock('../knowledge/index.js', () => ({ rulingDecidersOf }));
vi.mock('../agreements/index.js', () => ({ deciderWords: () => '' }));
vi.mock('./ops-scope.js', () => ({ namedProject: async () => null }));
const memberMessagesSince = vi.fn();
const insertAction = vi.fn();
vi.mock('./store.js', () => ({ memberMessagesSince, insertAction }));
const postInThread = vi.fn();
vi.mock('./thread.js', () => ({ postInThread }));
const tellRoomNotice = vi.fn();
vi.mock('./last-resort.js', () => ({ tellRoomNotice }));

const { capReached, exemptFromCap } = await import('./member-cap.js');

// ISS-1601: owners, project admins and declared deciders are never counted against the cap, and a
// ruling that names any member of the room (`*`) declares nobody in particular.
const room = { id: 'room-1', projectId: 'proj-1' } as never;
const config = (grants?: SupportRoomConfig['grants']): SupportRoomConfig => ({ grants });
const writer = { key: 'u-writer', label: 'writer' };
const temporary = {
  kind: 'temporary',
  temporaryAccountId: 't-1',
  label: 'writer',
  chatKey: 'u-writer',
} as const;

beforeEach(() => {
  holdersOf.mockReset().mockResolvedValue(new Map([['proj-1', ['admin-user']]]));
  rulingDecidersOf.mockReset().mockResolvedValue([]);
  memberMessagesSince.mockReset().mockResolvedValue(0);
  for (const post of [insertAction, postInThread, tellRoomNotice]) post.mockReset();
});

describe('who the per-person cap is never counted against', () => {
  it('counts an ordinary member', async () => {
    expect(await exemptFromCap(room, config(), writer, temporary)).toBe(false);
  });

  it("exempts the room's named owner, by the id the chat server signed", async () => {
    const grants = { abilities: ['owner_mode' as const], owner: 'u-writer' };
    expect(await exemptFromCap(room, config(grants), writer, temporary)).toBe(true);
    expect(
      await exemptFromCap(room, config(grants), { key: 'u-other', label: 'writer' }, temporary),
    ).toBe(false);
  });

  it('exempts a holder of project admin, by the Forge account the chat account is linked to', async () => {
    const admin = {
      kind: 'forge',
      userId: 'admin-user',
      temporaryAccountId: null,
      chatKey: 'u-writer',
    } as const;
    const member = { ...admin, userId: 'plain-user' };
    expect(await exemptFromCap(room, config(), writer, admin)).toBe(true);
    expect(await exemptFromCap(room, config(), writer, member)).toBe(false);
  });

  it('exempts a declared decider, and not the whole room a `*` ruling names', async () => {
    rulingDecidersOf.mockResolvedValue([{ member: '*', acts: ['filing'] }]);
    expect(await exemptFromCap(room, config(), writer, temporary)).toBe(false);
    rulingDecidersOf.mockResolvedValue([{ member: 'Writer', acts: ['filing'] }]);
    expect(await exemptFromCap(room, config(), writer, temporary)).toBe(true);
    rulingDecidersOf.mockResolvedValue([
      { member: 'someone', speaker: { externalId: 'u-writer' }, acts: ['filing'] },
    ]);
    expect(await exemptFromCap(room, config(), writer, temporary)).toBe(true);
  });
});

describe('the cap counts the last minute, thirty by default', () => {
  it('holds a writer at the cap, lets one under it, and counts since one minute ago', async () => {
    const now = new Date('2026-12-05T06:00:00Z');
    memberMessagesSince.mockResolvedValue(29);
    expect(await capReached(room, config(), writer, temporary, now)).toBe(false);
    memberMessagesSince.mockResolvedValue(30);
    expect(await capReached(room, config(), writer, temporary, now)).toBe(true);
    expect(memberMessagesSince).toHaveBeenLastCalledWith(
      'room-1',
      'u-writer',
      new Date('2026-12-05T05:59:00Z'),
    );
    expect(
      await capReached(room, config({ abilities: [], owner: 'u-writer' }), writer, temporary, now),
    ).toBe(false);
  });

  it('counts by the time each message was written: bind-time history, the thirty-first in one minute, thirty-one over two minutes (ISS-1717 c26)', async () => {
    const now = new Date('2026-12-05T06:00:00Z');
    let written: Date[] = [];
    memberMessagesSince.mockImplementation(
      async (_room: string, _key: string, since: Date) =>
        written.filter((at) => at >= since).length,
    );
    const spread = (n: number, overMs: number, endMs = 0) =>
      Array.from({ length: n }, (_, i) => new Date(now.getTime() - endMs - (overMs * i) / n));
    written = spread(40, 3_600_000, 3_600_000);
    expect(await capReached(room, config(), writer, temporary, now)).toBe(false);
    written = spread(30, 59_000);
    expect(await capReached(room, config(), writer, temporary, now)).toBe(true);
    written = spread(30, 120_000);
    expect(await capReached(room, config(), writer, temporary, now)).toBe(false);
  });

  it('posts no sentence of core to the room when it trips, and records nothing: the caller marks the message (ISS-1717 c26, ISS-2112)', async () => {
    memberMessagesSince.mockResolvedValue(30);
    expect(await capReached(room, config(), writer, temporary)).toBe(true);
    expect(postInThread).not.toHaveBeenCalled();
    expect(tellRoomNotice).not.toHaveBeenCalled();
    expect(insertAction).not.toHaveBeenCalled();
  });

  it('honours the room’s own figure', async () => {
    memberMessagesSince.mockResolvedValue(5);
    const own: SupportRoomConfig = { limits: { messagesPerUserPerMinute: 5 } };
    expect(await capReached(room, own, writer, temporary)).toBe(true);
  });
});
