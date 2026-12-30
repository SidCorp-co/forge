/**
 * A build round filed from a spec links back to the feedback the spec carries (ISS-1818). A feedback
 * item whose only delivery is a spec, plan or design issue reads triaged, owed a triage again
 * (`feedback/standing-carrier.ts:issuePhaseOf`); the rounds the spec's own run files afterwards carry
 * the request, so they join the item's carriers the moment an edge to that spec is written, by any door
 * (`dependency-service.ts:writeIssueDependency`): `relates` either way, or `blocks` where the round
 * depends on the spec. Only a live item routed to
 * issues in the same project takes one, and an edge to any other issue links nothing. The issue
 * kernel names the specs the new edges point at; the join is feedback's
 * (`feedback/round-link.ts:joinRoundToSpecFeedback`), filled at boot (`work-ports.ts`).
 */

import type { Tx } from '../db/client.js';
import { portSlot } from '../lib/port-slot.js';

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
  /** The key (REQ-n) of the requirement the live item `fbSeq` was routed to as a new one; null where it was not. */
  routedRequirementOf: (tx: Tx, projectId: string, fbSeq: number) => Promise<string | null>;
}>('issues round-feedback', 'provideRoundFeedbackPort');
export const provideRoundFeedbackPort = slot.provide;
const joinRoundToSpecFeedback = slot.port('joinRoundToSpecFeedback');
export const linkIssueToFeedback = slot.port('linkIssueToFeedback');
export const routedRequirementOf = slot.port('routedRequirementOf');

/**
 * The feedback ids the round `roundId` joined through an edge to `specId`. `blocks` reads from → to:
 * the round is the dependent only where it is the `to` side; `relates` joins either way.
 */
export async function linkEdgeToSpecFeedback(
  tx: Tx,
  edge: { projectId: string; kind: 'blocks' | 'relates'; toIssueId: string },
  roundId: string,
  specId: string,
): Promise<string[]> {
  if (edge.kind === 'blocks' && edge.toIssueId !== roundId) return [];
  return joinRoundToSpecFeedback(tx, edge.projectId, roundId, [specId]);
}
