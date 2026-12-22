// The tier of what an agent acts on (ISS-2034, ISS-2035, REQ-141): core reads which tier a resource
// is from the project's own declarations and refuses, by name, an act the tier does not reach. What a
// tier allows is the project's policy (`tiers` in the policy document, validated by `checkPolicy`,
// versioned by the policy door); the org's starting policy is what a project without its own reads.

import {
  effectiveTierAllows,
  TIER_BOUNDARY,
  type TierAct,
  type TierFacts,
  type TierReach,
  type TierRead,
  type TierResource,
  tierActRefusalDetail,
  tierOfResource,
  tierReachOf,
} from '@forge/contracts/tiers';
import { type Refusal, RefusalError } from '../lib/refusal.js';
import { environmentsOf } from './release-path.js';
import { readPolicy, readProjectConfig } from './service.js';

/** The project's declarations a tier is read from; a project with no document or policy has none. */
export async function readTierFacts(projectId: string): Promise<TierFacts> {
  const [held, policy] = await Promise.all([readProjectConfig(projectId), readPolicy(projectId)]);
  const tiers = policy?.document.tiers;
  return {
    environments: Object.fromEntries(
      held ? environmentsOf(held.document).map((e) => [e.name, e.declaration.tier]) : [],
    ),
    declared: tiers?.declared ?? {},
    allows: effectiveTierAllows(tiers?.allows),
  };
}

export type TierDecision = TierRead & { reach: TierReach; resource: TierResource; act: TierAct };

export function tierDecisionFrom(
  facts: TierFacts,
  resource: TierResource,
  act: TierAct,
): TierDecision {
  return { ...tierReachOf(resource, act, facts), resource, act };
}

export async function tierDecisionOf(
  projectId: string,
  resource: TierResource,
  act: TierAct,
): Promise<TierDecision> {
  return { ...tierReachOf(resource, act, await readTierFacts(projectId)), resource, act };
}

/** The refusal for an act the tier does not let an agent make alone, naming who may grant it. */
export function tierActRefusal(
  decision: TierDecision,
  grantors: string,
  instead?: string,
): Refusal {
  const { resource, tier, via, act, reach } = decision;
  const detail = tierActRefusalDetail({
    kind: resource.kind,
    name: resource.name ?? 'every environment',
    tier,
    act,
    reach,
    grantors,
    via,
    instead,
  });
  return { code: 'TIER_ACT_EXCEEDS', path: `/${resource.kind}`, detail };
}

export function tierActExceeds(
  decision: TierDecision,
  grantors: string,
  instead?: string,
): RefusalError {
  return new RefusalError([tierActRefusal(decision, grantors, instead)], 'TIER_ACT_EXCEEDS');
}

/**
 * An agent's act on a secret or a box is held at that resource's tier like every other: an agent
 * credential whose project's policy does not let it `act` there is refused TIER_ACT_EXCEEDS naming
 * the resource, its tier, the act and who may grant it. A person's act is not held here; an
 * undeclared resource reads as the strictest tier (ISS-2034, REQ-141 BC-1, BC-3).
 */
export async function requireAgentTier(
  projectId: string,
  agency: 'human' | 'agent' | string,
  resource: TierResource,
  act: TierAct,
  grantors: string,
  instead?: string,
): Promise<void> {
  if (agency !== 'agent') return;
  const decision = await tierDecisionOf(projectId, resource, act);
  if (decision.reach === 'allow') return;
  throw tierActExceeds(decision, grantors, instead);
}

/** What an agent reads of its project's tiers: each declared environment's tier, what each tier allows, and the boundary. */
export async function readTierView(projectId: string) {
  const facts = await readTierFacts(projectId);
  return {
    environments: Object.keys(facts.environments).map((name) => ({
      name,
      ...tierOfResource({ kind: 'environment', name }, facts),
    })),
    declared: facts.declared,
    allows: facts.allows,
    boundary: TIER_BOUNDARY,
    undeclared: 'a resource the project does not declare reads as the production tier',
  };
}
