/**
 * A build round filed from a spec links back to the feedback the spec carries (ISS-1818). A feedback
 * item whose only delivery is a spec, plan or design issue reads triaged, owed a triage again
 * (`feedback/standing-carrier.ts:issuePhaseOf`); the rounds the spec's own run files afterwards carry
 * the request, so they join the item's carriers the moment they are filed with an edge to that spec:
 * `relates` either way, or `blocks` where the round depends on the spec. Only a live item routed to
 * issues in the same project takes one, and an edge to any other issue links nothing. The issue
 * kernel names the specs the new edges point at; the join is feedback's
 * (`feedback/round-link.ts:joinRoundToSpecFeedback`), filled at boot (`work-ports.ts`).
 */

import type { Tx } from '../db/client.js';
import { portSlot } from '../lib/port-slot.js';
import type { AppliedIssueRelation } from './relations-service.js';

const slot = portSlot<{
  /** The feedback ids a new round joined, one per item a spec among `specIds` carries. */
  joinRoundToSpecFeedback: (
    tx: Tx,
    projectId: string,
    issueId: string,
    specIds: readonly string[],
  ) => Promise<string[]>;
  /** Links the new issue to the item `fbSeq` names where it is a live item of the project routed to issues; null where it is not. */
  linkIssueToFeedback: (
    tx: Tx,
    projectId: string,
    issueId: string,
    fbSeq: number,
  ) => Promise<string | null>;
}>('issues round-feedback', 'provideRoundFeedbackPort');
export const provideRoundFeedbackPort = slot.provide;
const joinRoundToSpecFeedback = slot.port('joinRoundToSpecFeedback');
export const linkIssueToFeedback = slot.port('linkIssueToFeedback');

/** The feedback ids the new round `issueId` joined, one per item that its spec carries. */
export async function linkRoundToSpecFeedback(
  tx: Tx,
  projectId: string,
  issueId: string,
  applied: readonly AppliedIssueRelation[],
): Promise<string[]> {
  const specIds = applied.flatMap((rel) => {
    if (!rel.created && !rel.updated) return [];
    // blocks reads from → to: the round is the dependent only where it is the `to` side
    if (rel.kind === 'blocks' && rel.toIssueId !== issueId) return [];
    const other = rel.fromIssueId === issueId ? rel.toIssueId : rel.fromIssueId;
    return other === issueId ? [] : [other];
  });
  if (specIds.length === 0) return [];
  return joinRoundToSpecFeedback(tx, projectId, issueId, specIds);
}
