// ISS-2418 c1, c2: an agent's read-only database account follows the tier policy; a granted one is recorded.

import type { ServerAccessKind, ServerEnvironment } from '@forge/contracts/servers';
import type { TierAct } from '@forge/contracts/tiers';
import type { serverAccessGrants } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import { recordProductionAct, tierActRefusal, tierDecisionOf } from '../project-config/index.js';

type Machine = { name: string; environment: ServerEnvironment };
type GrantRow = typeof serverAccessGrants.$inferSelect;

const actOf = (kind: ServerAccessKind): TierAct => (kind === 'db_readonly' ? 'read' : 'write');
const resourceOf = (m: Machine) => ({
  kind: 'server' as const,
  name: m.name,
  serverEnvironment: m.environment,
});

export async function accessRoute(
  projectId: string,
  machine: Machine,
  kind: ServerAccessKind,
  agency: 'human' | 'agent',
): Promise<{ refusal: Refusal } | { state: 'approved'; note: string } | { state: null }> {
  if (kind !== 'db_readonly' || agency !== 'agent') return { state: null };
  const decision = await tierDecisionOf(projectId, resourceOf(machine), 'read');
  if (decision.reach === 'refuse') {
    return { refusal: tierActRefusal(decision, 'a holder of servers.approve') };
  }
  if (decision.reach === 'approval') return { state: null };
  return {
    state: 'approved',
    note: `the project's tier policy lets an agent read on ${decision.tier} tier, so no approval waits behind a read-only account`,
  };
}

export async function recordGrantedAccess(
  projectId: string,
  row: GrantRow,
  approverId: string | null,
): Promise<void> {
  const machine = { name: row.serverName, environment: row.environment };
  const decision = await tierDecisionOf(projectId, resourceOf(machine), actOf(row.kind));
  const database = (row.scope as { database?: unknown }).database;
  await recordProductionAct({
    projectId,
    tier: decision.tier,
    act: decision.act,
    door: `server.access.${row.kind}`,
    resource: { kind: 'server', name: row.serverName },
    userId: row.granteeId,
    agency: row.granteeAgency,
    tokenId: row.granteeTokenId,
    detail: {
      grant: row.id,
      ...(typeof database === 'string' ? { database } : {}),
      ...(approverId ? { approvedBy: approverId } : {}),
    },
  });
}
