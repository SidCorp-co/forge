// Approval (ISS-2280): the service's environment can only add to the machine's tier, never take from it.

import {
  type ServerActionEntry,
  type ServerEnvironment,
  type ServerKind,
  serverActionsOf,
} from '@forge/contracts/servers';
import {
  SERVER_ENVIRONMENT_TIER,
  type TierFacts,
  type TierReach,
  tierOfResource,
} from '@forge/contracts/tiers';
import type { Refusal } from '../lib/refusal.js';
import { type TierDecision, tierActRefusal, tierDecisionFrom } from '../project-config/index.js';

/** A service that declares no environment (null) takes its machine's tier. */
function serviceReach(
  entry: Pick<ServerActionEntry, 'writes' | 'needsApproval'>,
  service: ServerEnvironment | null,
  allows: TierFacts['allows'],
): TierReach {
  const own = entry.needsApproval ? 'approval' : 'allow';
  if (service === null) return own;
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
  const reach = serviceReach(entry, service, facts.allows);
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

/** What an order for this service meets, action by action: the refused ones are left out. */
export function serviceActions(
  facts: TierFacts,
  server: { name: string; kind: ServerKind; environment: ServerEnvironment },
  service: ServerEnvironment | null,
): ServerActionEntry[] {
  const resource = {
    kind: 'server' as const,
    name: server.name,
    serverEnvironment: server.environment,
  };
  const { tier } = tierOfResource(resource, facts);
  return serverActionsOf(server.kind, server.environment, facts.allows[tier]).flatMap((entry) => {
    const machine = tierDecisionFrom(facts, resource, entry.writes ? 'write' : 'read');
    const reached = orderReach(facts, machine, entry, service);
    return 'refusal' in reached ? [] : [reached.entry];
  });
}
