// The resource tiers composed at the root (ADR 0008; ISS-2034, ISS-2035): project-config decides them
// and reads the policy text knowledge keeps and the machines servers keep; knowledge asks
// project-config what a changed policy opens or names wrongly before it puts one in force.

import { TIER_POLICY_SLUG } from '@forge/contracts/tiers';
import { provideTierPolicyPorts, textInForce } from './knowledge/index.js';
import { tierPolicyLooseningRefusals, tierPolicyUnknownRefusals } from './project-config/index.js';
import { serversOfProject } from './servers/index.js';

/** What project-config's own ports read for a tier. */
export const TIER_READS = {
  tierPolicyInForce: (projectId: string) => textInForce(projectId, TIER_POLICY_SLUG),
  serversHeld: serversOfProject,
};

export function provideTierPorts(): void {
  provideTierPolicyPorts({
    tierPolicyLoosenings: tierPolicyLooseningRefusals,
    tierPolicyUnknown: tierPolicyUnknownRefusals,
  });
}
