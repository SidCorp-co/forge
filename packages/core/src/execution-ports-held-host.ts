// The merges and branch moves a master's holds wait on (FB-1661), read on the project's source host
// for `masters/hold-watch.ts`; a host Forge cannot reach is said with why, never read as no change.

import { resolveSourceHost } from './integrations/source-host/index.js';
import type { EventWatched, HeldEvents } from './masters/index.js';

const clock = (at: Date) => `${at.toISOString().slice(11, 16)}Z`;

function mergeState(cr: { state: string; mergedAt: string | null }): {
  state: string;
  open: boolean;
} {
  if (cr.mergedAt || cr.state === 'merged') return { state: 'merged', open: false };
  if (cr.state === 'closed') return { state: 'closed unmerged', open: false };
  return { state: 'open', open: true };
}

export async function heldHostEventsOf(
  projectId: string,
  named: Pick<HeldEvents, 'merge' | 'branch'>,
  now: Date,
  resolve: typeof resolveSourceHost = resolveSourceHost,
): Promise<EventWatched[]> {
  if (named.merge.length === 0 && named.branch.length === 0) return [];
  const read = `read ${clock(now)}`;
  const branchSaid = (ref: string) => {
    const [branch, from] = ref.split('@');
    return { branch: branch ?? ref, from: from ?? '', said: `branch ${branch} moves from ${from}` };
  };
  const unread = (why: string): EventWatched[] => [
    ...named.merge.map((n) => ({
      what: `merge ${n}`,
      said: `merge request ${n}`,
      state: 'not read',
      open: true,
      unread: why,
    })),
    ...named.branch.map((ref) => ({
      what: `branch ${ref}`,
      said: branchSaid(ref).said,
      state: 'not read',
      open: true,
      unread: why,
    })),
  ];
  let host: Awaited<ReturnType<typeof resolveSourceHost>>;
  try {
    host = await resolve(projectId, 'kernel');
  } catch (err) {
    return unread(err instanceof Error ? err.message : String(err));
  }
  const one = async (
    what: string,
    said: string,
    readIt: () => Promise<{ state: string; open: boolean }>,
  ) => {
    try {
      const r = await readIt();
      return { what, said, state: `${r.state}, ${read}`, open: r.open };
    } catch (err) {
      const why = `${host.fullName} answered: ${err instanceof Error ? err.message : String(err)}`;
      return { what, said, state: 'not read', open: true, unread: why };
    }
  };
  return Promise.all([
    ...named.merge.map((n) =>
      one(`merge ${n}`, `merge request ${host.words.sigil}${n}`, async () =>
        mergeState(await host.readChangeRequest(Number(n))),
      ),
    ),
    ...named.branch.map((ref) => {
      const { branch, from, said } = branchSaid(ref);
      return one(`branch ${ref}`, said, async () => {
        const head = (await host.branchHead(branch)).toLowerCase();
        return head.startsWith(from)
          ? { state: `still at ${head.slice(0, 8)}`, open: true }
          : { state: `moved to ${head.slice(0, 8)}`, open: false };
      });
    }),
  ]);
}
