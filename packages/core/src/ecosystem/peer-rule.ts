// The one definition of "shown as a peer" (ISS-2128): the members the ecosystem's visibility shows a
// reader (`party.ts:visibleMembers`) plus every member that publishes a contract into that ecosystem.
// The peer list (`peer-read.ts:ecosystemPeers`) and the handoff door (`fence-way.ts:fenceChannelWay`)
// both read it, so a project listed as a peer is one a finding may be handed to, and no other is.

import type { PartyGraph } from './party.js';
import { visibleMembers } from './party.js';

/** The slice of a member's held interface the rule reads: where its contracts are published. */
export interface PublishingInterface {
  document: { publishes?: Record<string, { ecosystems: readonly string[] }> };
}

/** Whether `iface` publishes at least one contract into `ecosystemId`. */
export function publishesInto(iface: PublishingInterface | null | undefined, ecosystemId: string) {
  return Object.values(iface?.document.publishes ?? {}).some((p) =>
    p.ecosystems.includes(ecosystemId),
  );
}

/** Whether `member` is shown to `readers` as a peer in `ecosystemId`. */
export function isListedPeer(
  graph: PartyGraph,
  readers: ReadonlySet<string>,
  ecosystemId: string,
  member: string,
  iface: PublishingInterface | null | undefined,
): boolean {
  return (
    visibleMembers(graph, readers, ecosystemId).has(member) || publishesInto(iface, ecosystemId)
  );
}
