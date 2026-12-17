// @direct-test-of packages/core/src/integrations/rocketchat/inbound-gate.ts
// ISS-1885: an edit is tracked under its id and its version, so each version is taken once and a
// redelivered frame of one is not taken again; an edit no longer skips at the gate.

import { describe, expect, it } from 'vitest';
import type { RocketChatIncomingMessage } from './ddp-client.js';
import { createSeenTracker, decideSkip, versionedKey } from './inbound-gate.js';

const base: RocketChatIncomingMessage = {
  id: 'm1',
  rid: 'r',
  text: 'hello',
  userId: 'u',
  isSystem: false,
  isEdited: false,
  images: [],
  mentions: [],
};

describe('the versions of one message', () => {
  it('an original is tracked by its id and each edit by its id and version', () => {
    expect(versionedKey(base)).toBe('m1');
    expect(versionedKey({ ...base, isEdited: true, editedAt: '2026-12-17T10:00:00.000Z' })).toBe(
      'm1@2026-12-17T10:00:00.000Z',
    );
  });
  it('takes each version once: a second edit is new, a redelivered one is not', () => {
    const seen = createSeenTracker();
    const v1 = { ...base, isEdited: true, editedAt: 'a' };
    const v2 = { ...base, isEdited: true, editedAt: 'b' };
    expect([seen(versionedKey(base)), seen(versionedKey(v1)), seen(versionedKey(v2))]).toEqual([
      false,
      false,
      false,
    ]);
    expect([seen(versionedKey(v1)), seen(versionedKey(base))]).toEqual([true, true]);
  });
  it('an edit is no longer skipped at the gate; the bot, a system line and an empty one still are', () => {
    expect(decideSkip({ ...base, isEdited: true }, 'bot')).toBeNull();
    expect(decideSkip({ ...base, userId: 'bot' }, 'bot')).toBe('own-message');
    expect(decideSkip({ ...base, isSystem: true }, 'bot')).toBe('system');
    expect(decideSkip({ ...base, text: ' ' }, 'bot')).toBe('empty');
  });
});
