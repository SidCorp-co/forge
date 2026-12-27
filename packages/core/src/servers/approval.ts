// Whether an order waits for a person (ISS-2280): the machine's tier decides as before, and the
// service's declared environment can only add to it, never take from it.

import {
  type ResourceTier,
  SERVER_ENVIRONMENT_TIER,
  type TierFacts,
  type TierReach,
} from '@forge/contracts/tiers';
import type { ServerActionEntry, ServerEnvironment } from '@forge/contracts/servers';

/**
 * What the policy reaches for this act once the service is read beside its machine. A declared
 * service environment takes the policy of its tier; a write to a service that declares none waits
 * unless the machine reads as development or a sandbox.
 */
export function serviceReach(
  entry: Pick<ServerActionEntry, 'writes' | 'needsApproval'>,
  machine: ResourceTier,
  service: ServerEnvironment | null,
  allows: TierFacts['allows'],
): TierReach {
  const own = entry.needsApproval ? 'approval' : 'allow';
  const isolated = machine === 'development' || machine === 'sandbox';
  if (service === null) return entry.writes && !isolated ? 'approval' : own;
  const theirs = allows[SERVER_ENVIRONMENT_TIER[service] ?? 'production'][
    entry.writes ? 'write' : 'read'
  ];
  return theirs === 'allow' ? own : theirs;
}
