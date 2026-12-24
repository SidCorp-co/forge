// ISS-2149: the post and both reads of a shared operations room apply one reach rule.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
  recorded: { sid: 'T-own', other: 'T-other' } as Record<string, string>,
  members: new Set<string>(),
  placedOn: new Set<string>(),
};
vi.mock('../db/client.js', () => ({
  // placedOn's one query binds (rid, thread, project): a row exists where that thread is placed on that project
  db: {
    execute: async (q: { queryChunks: unknown[] }) => {
      const [, thread, project] = q.queryChunks.filter((c) => typeof c === 'string');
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
  topLevelThreadOf: async () => ({ ok: true, value: 'T-own' }),
  projectThreadOfRoom: async () => 'T-own',
}));

const { sharedReach } = await import('./shared-thread.js');
const room = { id: 'r1', rid: 'R', kind: 'operations', scope: 'forge', bindingId: 'b' } as never;
const followed = [{ room }];

beforeEach(() => {
  state.members.clear();
  state.placedOn.clear();
});

describe('sharedReach', () => {
  it('refuses another project\u2019s recorded thread by name, naming the caller\u2019s own', async () => {
    const out = await sharedReach('p', followed, undefined, 'T-other', 'Nothing was read.');
    expect(out?.ok).toBe(false);
    const text = JSON.stringify(out);
    expect(text).toContain("thread T-other of R is another project's");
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
});
