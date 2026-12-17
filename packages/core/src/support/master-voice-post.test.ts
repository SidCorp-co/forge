// ISS-1885 (REQ-128 BC-5, BC-6): a master posts in a converted room's thread only as its owner, and
// answers one message once unless it names the new fact it follows up on.
// @direct-test-of packages/core/src/support/master-voice-post.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  voice: vi.fn(),
  owned: vi.fn(),
  siblings: vi.fn(),
  screen: vi.fn(),
  post: vi.fn(),
  insert: vi.fn(),
}));
vi.mock('../projects/index.js', () => ({ orgSiblingProjects: m.siblings }));
vi.mock('./master-voice.js', () => ({ masterVoiceOf: m.voice }));
vi.mock('./master-voice-owed.js', () => ({ ownedInThread: m.owned }));
vi.mock('./screen.js', () => ({ screenForThread: m.screen }));
vi.mock('./store.js', () => ({ insertAction: m.insert }));
vi.mock('./thread.js', () => ({
  postInThread: m.post,
  scrubbedForRoom: async (_: unknown, t: string) => t,
}));

import { postInVoicedThread, voicedThread } from './master-voice-post.js';

const room = { id: 'r1', rid: 'g1', projectId: 'p-home' } as never;
const owner = (projectId: string, answered: boolean, chooser = false) => ({
  owner: {
    project: projectId,
    projectId,
    rule: 'room',
    ...(chooser ? { chooser: true as const } : {}),
  },
  answered,
});
const input = { thread: 't1', text: 'fixed and deployed' };
const actor = { userId: 'u', projectId: 'p-a' };

beforeEach(() => {
  vi.resetAllMocks();
  m.siblings.mockResolvedValue([{ id: 'p-a', slug: 'a' }]);
  m.screen.mockResolvedValue({ ok: true, value: { text: 'fixed and deployed', proof: {} } });
  m.post.mockResolvedValue({ messageId: 'rc-1', conversationId: 'c1', text: 'fixed and deployed' });
});

describe('which threads are voiced by a master', () => {
  it('only a converted room, and only where core named an owner', async () => {
    m.voice.mockResolvedValue(null);
    expect(await voicedThread(room, 't1')).toBeNull();
    m.voice.mockResolvedValue({ projects: ['a'] });
    m.owned.mockResolvedValue([]);
    expect(await voicedThread(room, 't1')).toBeNull();
    m.owned.mockResolvedValue([owner('p-a', false)]);
    expect(await voicedThread(room, 't1')).toHaveLength(1);
  });
});

describe('a post in a voiced thread', () => {
  it('posts for the owner, once, and records it as the master post that answers the thread', async () => {
    const out = await postInVoicedThread(actor, room, 'c1', input, [owner('p-a', false)] as never);
    expect(out.ok).toBe(true);
    expect(m.post).toHaveBeenCalledOnce();
    expect(m.insert).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'routed', tool: 'master_post', externalId: 'rc-1' }),
    );
  });
  it("refuses another project's master naming the owner, and posts nothing", async () => {
    const out = await postInVoicedThread(actor, room, 'c1', input, [owner('p-b', false)] as never);
    expect(!out.ok && out.refusals[0]?.code).toBe('MASTER_VOICE_NOT_OWNER');
    expect(m.post).not.toHaveBeenCalled();
  });
  it('refuses a second answer to an answered message, and lets a named follow-up through', async () => {
    const answered = [owner('p-a', true)] as never;
    const twice = await postInVoicedThread(actor, room, 'c1', input, answered);
    expect(!twice.ok && twice.refusals[0]?.code).toBe('MASTER_VOICE_ALREADY_ANSWERED');
    expect(m.post).not.toHaveBeenCalled();
    const follow = await postInVoicedThread(
      actor,
      room,
      'c1',
      { ...input, followsUp: 'rc-0' },
      answered,
    );
    expect(follow.ok).toBe(true);
  });
  it('posts nothing where the screen refuses the words', async () => {
    m.screen.mockResolvedValue({ ok: false, refusals: [{ code: 'SUPPORT_REPLY_REFUSED' }] });
    const out = await postInVoicedThread(actor, room, 'c1', input, [owner('p-a', false)] as never);
    expect(out.ok).toBe(false);
    expect(m.post).not.toHaveBeenCalled();
  });
});
