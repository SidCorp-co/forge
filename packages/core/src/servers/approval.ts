// Approval (ISS-2280): the service's environment can only add to the machine's tier, never take from it.

import type { ServerActionEntry, ServerEnvironment } from '@forge/contracts/servers';
import {
  type ResourceTier,
  SERVER_ENVIRONMENT_TIER,
  type TierFacts,
  type TierReach,
} from '@forge/contracts/tiers';
import type { Refusal } from '../lib/refusal.js';
import { type TierDecision, tierActRefusal, tierDecisionFrom } from '../project-config/index.js';

function serviceReach(
  entry: Pick<ServerActionEntry, 'writes' | 'needsApproval'>,
  machine: ResourceTier,
  service: ServerEnvironment | null,
  allows: TierFacts['allows'],
): TierReach {
  const own = entry.needsApproval ? 'approval' : 'allow';
  const isolated = machine === 'development' || machine === 'sandbox';
  if (service === null) return entry.writes && !isolated ? 'approval' : own;
  const theirs =
    allows[SERVER_ENVIRONMENT_TIER[service] ?? 'production'][entry.writes ? 'write' : 'read'];
  return theirs === 'allow' ? own : theirs;
}

export function orderReach(
  facts: TierFacts,
  machine: TierDecision,
  entry: ServerActionEntry,
  service: ServerEnvironment | null,
): { refusal: Refusal } | { entry: ServerActionEntry } {
  const reach = serviceReach(entry, machine.tier, service, facts.allows);
  if (machine.reach !== 'refuse' && reach !== 'refuse') {
    return { entry: { ...entry, needsApproval: reach === 'approval' } };
  }
  const refusing =
    machine.reach === 'refuse' || service === null
      ? machine
      : tierDecisionFrom(
          facts,
          { kind: 'server', name: null, serverEnvironment: service },
          machine.act,
        );
  return { refusal: tierActRefusal(refusing, 'a holder of servers.approve') };
}
