// ISS-1885 (REQ-128): a master's post in a voiced room's thread is posted and recorded as the master's, with
// no core check of owner or count; the screen still refuses words a room may not read.
// @direct-test-of packages/core/src/support/master-voice-post.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  voice: vi.fn(),
  screen: vi.fn(),
  post: vi.fn(),
  insert: vi.fn(),
}));
vi.mock('./master-voice.js', () => ({ masterVoiceOf: m.voice }));
vi.mock('./screen.js', () => ({ screenForThread: m.screen }));
vi.mock('./store.js', () => ({ insertAction: m.insert }));
vi.mock('./thread.js', () => ({
  postInThread: m.post,
  scrubbedForRoom: async (_: unknown, t: string) => t,
}));

import { isVoiced, postInVoicedThread } from './master-voice-post.js';

const room = { id: 'r1', rid: 'g1', projectId: 'p-home', bindingId: 'b' } as never;
const input = { thread: 't1', text: 'fixed and deployed' };
const actor = { userId: 'u', projectId: 'p-a' };

beforeEach(() => {
  vi.resetAllMocks();
  m.screen.mockResolvedValue({ ok: true, value: { text: 'fixed and deployed', proof: {} } });
  m.post.mockResolvedValue({ messageId: 'rc-1', conversationId: 'c1', text: 'fixed and deployed' });
});

describe('a voiced room', () => {
  it('is one whose binding carries masterVoice', async () => {
    m.voice.mockResolvedValue(null);
    expect(await isVoiced(room)).toBe(false);
    m.voice.mockResolvedValue({ projects: ['a'] });
    expect(await isVoiced(room)).toBe(true);
  });
});

describe('a post in a voiced thread', () => {
  it('posts and records it as the master post, for the project it speaks for', async () => {
    const out = await postInVoicedThread(actor, room, 'c1', input);
    expect(out.ok).toBe(true);
    expect(m.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'routed',
        tool: 'master_post',
        externalId: 'rc-1',
        input: expect.objectContaining({ for: 'p-a', voice: 'master' }),
      }),
    );
  });
  it('is not refused for being a second post: that is the master discipline, not a core gate', async () => {
    await postInVoicedThread(actor, room, 'c1', input);
    const again = await postInVoicedThread(actor, room, 'c1', input);
    expect(again.ok).toBe(true);
    expect(m.post).toHaveBeenCalledTimes(2);
  });
  it('posts nothing where the screen refuses the words', async () => {
    m.screen.mockResolvedValue({ ok: false, refusals: [{ code: 'SUPPORT_REPLY_REFUSED' }] });
    const out = await postInVoicedThread(actor, room, 'c1', input);
    expect(out.ok).toBe(false);
    expect(m.post).not.toHaveBeenCalled();
  });
});
