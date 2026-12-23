// The tier of what an agent acts on (ISS-2034, ISS-2035, REQ-141): core reads which tier a resource
// is from the project's own declarations and refuses, by name, an act the tier does not reach. What a
// tier allows is the project's `tier-policy` teaching text (REQ-140 BC-1), else the starting policy.

import {
  effectiveTierAllows,
  TIER_BOUNDARY,
  TIER_POLICY_SLUG,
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
import { readProjectConfig } from './service.js';
import { policyInForce, type TierPolicySource } from './tier-policy.js';

/** The project's declarations a tier is read from; a project with no document or policy has none. */
export async function readTierFacts(projectId: string): Promise<TierFacts> {
  return (await factsAndSource(projectId)).facts;
}

async function factsAndSource(
  projectId: string,
): Promise<{ facts: TierFacts; source: TierPolicySource }> {
  const [held, { policy: tiers, source }] = await Promise.all([
    readProjectConfig(projectId),
    policyInForce(projectId),
  ]);
  const facts: TierFacts = {
    environments: Object.fromEntries(
      held ? environmentsOf(held.document).map((e) => [e.name, e.declaration.tier]) : [],
    ),
    declared: tiers.declared ?? {},
    allows: effectiveTierAllows(tiers.allows),
  };
  return { facts, source };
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
  const { facts, source } = await factsAndSource(projectId);
  return {
    policy: { slug: TIER_POLICY_SLUG, ...source },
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
