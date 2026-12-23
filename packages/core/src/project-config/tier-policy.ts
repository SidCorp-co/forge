// The tier policy in force for a project, read from the teaching snapshots (ISS-2035, REQ-140 BC-1).

import { type PolicyTiers, readTierPolicy, TIER_POLICY_SLUG } from '@forge/contracts/tiers';
import { RefusalError } from '../lib/refusal.js';
import { projectConfigPorts } from './ports.js';

/** Where the policy in force was read: the tier that holds it and the snapshot, or the starting policy. */
export type TierPolicySource =
  | { from: 'starting-policy' }
  | { from: 'platform' | 'org' | 'project'; snapshotId: string; version: number };

export async function policyInForce(
  projectId: string,
): Promise<{ policy: PolicyTiers; source: TierPolicySource }> {
  const held = await projectConfigPorts().tierPolicyInForce(projectId);
  if (!held) return { policy: {}, source: { from: 'starting-policy' } };
  const read = readTierPolicy(held.body);
  if (!read.ok) {
    throw new RefusalError(
      read.problems.map((p) => ({
        ...p,
        detail: `the \`${TIER_POLICY_SLUG}\` text in force (${held.from}, snapshot ${held.snapshotId}) no longer reads as a policy, so no tier is decided from it: ${p.detail}. Write it again and activate it, or roll it back`,
      })),
      'TIER_POLICY_MALFORMED',
    );
  }
  const { from, snapshotId, version } = held;
  return { policy: read.policy, source: { from, snapshotId, version } };
}

export const tiersDeclaredOf = async (projectId: string): Promise<PolicyTiers['declared']> =>
  (await policyInForce(projectId)).policy.declared;
