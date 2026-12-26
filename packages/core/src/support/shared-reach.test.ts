// ISS-2149: the post and both reads of a shared operations room apply one reach rule.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
  recorded: { sid: 'T-own', other: 'T-other' } as Record<string, string>,
  members: new Set<string>(),
  placedOn: new Set<string>(),
  own: 'T-own' as string | null,
  chat: new Set<string>(),
};
vi.mock('../db/client.js', () => ({
  db: {
    execute: async (q: { queryChunks: unknown[] }) => {
      // the placement test is a nested fragment: its project is read from inside it
      const flat = (x: { queryChunks: unknown[] }): unknown[] =>
        x.queryChunks.flatMap((c) =>
          c && typeof c === 'object' && 'queryChunks' in c ? flat(c as typeof x) : [c],
        );
      const [, thread, project] = flat(q).filter((c) => typeof c === 'string');
      return state.placedOn.has(`${thread}|${project}`) ? [{}] : [];
    },
  },
}));
vi.mock('../integrations/index.js', () => ({
  findBindingWithConnectionById: async () => ({
    binding: { config: { operations: { threads: { R: state.recorded } } } },
  }),
}));
vi.mock('./store.js', () => ({
  threadMembers: async (_id: string, t: string) => (state.members.has(t) ? [{}] : []),
}));
vi.mock('./thread.js', () => ({
  topLevelThreadOf: async () =>
    state.own
      ? { ok: true, value: state.own }
      : { ok: false, refusals: [{ code: 'SUPPORT_PROJECT_THREAD_UNRECORDED' }] },
  projectThreadOfRoom: async () => state.own,
}));
vi.mock('./thread-conversation.js', () => ({ threadConversation: async () => null }));
vi.mock('./master-post-root.js', () => ({
  rootOf: async (_rooms: unknown, t: string) =>
    state.chat.has(t) ? { kind: 'root', rid: 'R' } : { kind: 'unknown' },
}));

const { sharedReach } = await import('./shared-thread.js');
const room = { id: 'r1', rid: 'R', kind: 'operations', scope: 'forge', bindingId: 'b' } as never;
const followed = [{ room }];

beforeEach(() => {
  state.members.clear();
  state.placedOn.clear();
  state.chat.clear();
  state.own = 'T-own';
});

describe('sharedReach', () => {
  it('refuses another project\u2019s recorded thread by name, naming the caller\u2019s own', async () => {
    const out = await sharedReach('p', followed, undefined, 'T-other', 'Nothing was read.');
    expect(out?.ok).toBe(false);
    const text = JSON.stringify(out);
    expect(text).toContain("thread T-other of R is another project's (other's)");
    expect(text).toContain('T-own');
    expect(text).not.toContain('neither this project');
    expect(text).toContain('Nothing was read.');
  });
  it('lets in a thread a member wrote in that no project records (read as the post is)', async () => {
    state.members.add('T-free');
    const out = await sharedReach('p', followed, undefined, 'T-free', 'x');
    expect(out).toEqual({ ok: true, value: followed[0] });
  });
  it('decides nothing for an unrecorded thread with no named room, so unknown stays unknown', async () => {
    expect(await sharedReach('p', followed, undefined, 'T-none', 'x')).toBeNull();
  });
  it('refuses an unrecorded memberless thread of a named shared room, as the post does', async () => {
    const out = await sharedReach('p', followed, 'R', 'T-none', 'x');
    expect(out?.ok).toBe(false);
  });
  it("lets in another project's recorded thread a message of is placed on the caller (ISS-2227)", async () => {
    state.placedOn.add('T-other|p');
    const out = await sharedReach('p', followed, undefined, 'T-other', 'x');
    expect(out).toEqual({ ok: true, value: followed[0] });
  });
  it('still refuses that thread where the placement is on another project', async () => {
    state.placedOn.add('T-other|someone-else');
    expect((await sharedReach('p', followed, undefined, 'T-other', 'x'))?.ok).toBe(false);
  });
  // ISS-2149 c3, judged short on dev.1152: the two refusals that were not true
  it("tells a caller with no recorded thread there that the thread is another project's, ending in its own words", async () => {
    state.own = null;
    state.members.add('T-other');
    for (const rid of [undefined, 'R']) {
      const out = await sharedReach('p', followed, rid, 'T-other', 'Nothing was read.');
      const text = JSON.stringify(out);
      expect(out?.ok).toBe(false);
      expect(text).toContain("thread T-other of R is another project's (other's)");
      expect(text).toContain('records no thread for this project');
      expect(text).not.toContain('no member wrote');
      expect(text).toContain('Nothing was read.');
      expect(text).not.toContain('Nothing was posted.');
    }
  });
  it('says a thread that does not exist in the named room does not, never that it is another project\u2019s', async () => {
    for (const own of ['T-own', null]) {
      state.own = own;
      const out = await sharedReach('p', followed, 'R', 'T-none', 'Nothing was read.');
      const text = JSON.stringify(out);
      expect(out?.ok).toBe(false);
      expect(text).toContain('SUPPORT_THREAD_UNKNOWN');
      expect(text).toContain(
        "neither this project's record nor the chat server holds a thread T-none in R",
      );
      expect(text).not.toContain("another project's");
    }
  });
  it('refuses an existing thread of the named room nobody records nor wrote in for having no standing', async () => {
    state.chat.add('T-bot');
    const text = JSON.stringify(await sharedReach('p', followed, 'R', 'T-bot', 'x'));
    expect(text).toContain('no standing');
    expect(text).toContain("this project's own there is T-own");
    expect(text).not.toContain("another project's");
  });
});
