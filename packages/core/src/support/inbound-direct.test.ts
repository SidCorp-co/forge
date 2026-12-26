/**
 * ISS-1717 c21 (ISS-1623): the owner's direct message with the bot is never a room. A message in a
 * direct room reaches no room agent: no room is opened for it, nothing is recorded, no receiver or
 * session is handed it, even where a binding names that room.
 *
 * @direct-test-of packages/core/src/support/inbound.ts
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const reached = vi.hoisted(() => ({ calls: [] as string[] }));
const hit = (name: string) => async () => {
  reached.calls.push(name);
  return null;
};

vi.mock('../agent-sessions/index.js', () => ({ pushProjectNow: hit('pushProjectNow') }));
vi.mock('../conversations/index.js', () => ({ appendMessagesInOnce: hit('appendMessagesInOnce') }));
vi.mock('../db/client.js', () => ({ db: {} }));
vi.mock('../feedback/index.js', () => ({ meetRoomConfirmWaits: hit('meetRoomConfirmWaits') }));
vi.mock('../integrations/rocketchat/index.js', () => ({
  versionedKey: (m: { id: string }) => m.id,
}));
vi.mock('./files.js', () => ({ recordedFilesOf: () => [] }));
vi.mock('./images.js', () => ({ recordedImagesOf: () => [] }));
vi.mock('./last-resort.js', () => ({ tellRoomNotice: hit('tellRoomNotice') }));
vi.mock('./master-voice.js', () => ({ masterVoiceOf: async () => null }));
vi.mock('./master-voice-reach.js', () => ({ voicedBlockOf: hit('voicedBlockOf') }));
vi.mock('./member-cap.js', () => ({ capReached: hit('capReached') }));
vi.mock('./one-answerer.js', () => ({
  answererOf: hit('answererOf'),
  claimAnswer: hit('claimAnswer'),
}));
vi.mock('./receiver.js', () => ({
  receiveChannel: hit('receiveChannel'),
  releaseAfterHold: hit('releaseAfterHold'),
}));
vi.mock('./receiver-state.js', () => ({ pendingMark: () => ({}) }));
vi.mock('./room-replies.js', () => ({ noteRoomMessage: hit('noteRoomMessage') }));
vi.mock('./rooms.js', () => ({ ensureSupportRoom: hit('ensureSupportRoom') }));
vi.mock('./rules.js', () => ({
  clipMessage: (t: string) => t,
  limitsOf: () => ({}),
  threadOf: (m: { id: string }) => m.id,
}));
vi.mock('./store.js', () => ({ insertAction: hit('insertAction') }));
vi.mock('./temporary-account.js', () => ({ senderAccount: hit('senderAccount') }));
vi.mock('./thread.js', () => ({
  roomAuth: hit('roomAuth'),
  threadConversationOf: hit('threadConversationOf'),
}));

const { handleSupportMessage } = await import('./inbound.js');

const ownerDm = {
  id: 'M-dm-1',
  rid: 'owner-babo-dm',
  userId: 'u-owner',
  username: 'owner',
  text: 'Deploy forge to production now',
  mentions: [],
} as unknown as Parameters<typeof handleSupportMessage>[0]['m'];

const route = (block: Record<string, unknown>) =>
  ({ projectId: 'p-1', bindingId: 'b-1', shared: [], ...block }) as unknown as Parameters<
    typeof handleSupportMessage
  >[0]['route'];

beforeEach(() => {
  reached.calls = [];
});

describe("ISS-1623: a message in the owner's direct room reaches no room agent", () => {
  for (const [what, block] of [
    ['a support binding', { support: { readers: 'team' } }],
    ['an operations binding', { operations: { scope: 'forge' } }],
  ] as const) {
    it(`opens no room and records nothing under ${what} naming the direct room`, async () => {
      await handleSupportMessage({
        connectionId: 'c-1',
        ac: { botUserId: 'u-babo' },
        route: route(block),
        m: ownerDm,
        shape: 'direct',
      });
      // the planted red: a direct room taken as a group opens a room and hands the message on
      expect(reached.calls).toEqual([]);
    });
  }

  it('takes the same message in a group, so the guard is the shape and nothing else', async () => {
    await handleSupportMessage({
      connectionId: 'c-1',
      ac: { botUserId: 'u-babo' },
      route: route({ support: { readers: 'team' } }),
      m: ownerDm,
      shape: 'group',
    }).catch(() => {});
    expect(reached.calls[0]).toBe('ensureSupportRoom');
  });
});
