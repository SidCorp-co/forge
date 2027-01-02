// ISS-2418 c1, c2: an agent's credential grant follows the tier policy like an order; a granted one is recorded.

import type { ServerAccessKind, ServerEnvironment } from '@forge/contracts/servers';
import { TIER_REACHES, type TierAct, type TierResource } from '@forge/contracts/tiers';
import type { serverAccessGrants } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import {
  approvalDetail,
  approvalFor,
  keepHeldAct,
  recordProductionAct,
  type TierDecision,
  tierActRefusal,
  tierDecisionOf,
} from '../project-config/index.js';

type Machine = { name: string; environment: ServerEnvironment };
type GrantRow = typeof serverAccessGrants.$inferSelect;
type Word = { approvedBy: string; messageId: string };
export type AccessRoute =
  | { refusal: Refusal }
  | { state: 'approved' | 'active'; note: string; word?: Word }
  | { state: null; note?: string };

const actsOf = (kind: ServerAccessKind): TierAct[] => {
  if (kind === 'db_readonly') return ['read'];
  if (kind === 'root_session') return ['write', 'configure'];
  return ['write'];
};
const resourceOf = (m: Machine) => ({
  kind: 'server' as const,
  name: m.name,
  serverEnvironment: m.environment,
});

export async function strictestOf(
  projectId: string,
  resource: TierResource,
  acts: readonly TierAct[],
): Promise<TierDecision> {
  const all: TierDecision[] = [];
  for (const act of acts) all.push(await tierDecisionOf(projectId, resource, act));
  const rank = (d: TierDecision) => TIER_REACHES.indexOf(d.reach);
  return all.reduce((a, b) => (rank(b) < rank(a) ? b : a));
}

const decisionOf = (projectId: string, machine: Machine, kind: ServerAccessKind) =>
  strictestOf(projectId, resourceOf(machine), actsOf(kind));

export async function accessRoute(
  projectId: string,
  machine: Machine,
  kind: ServerAccessKind,
  agency: 'human' | 'agent',
): Promise<AccessRoute> {
  if (kind === 'ssh_cert' || agency !== 'agent') return { state: null };
  const decision = await decisionOf(projectId, machine, kind);
  if (decision.reach === 'refuse') {
    return { refusal: tierActRefusal(decision, 'a holder of servers.approve') };
  }
  const state = kind === 'root_session' ? 'active' : 'approved';
  if (decision.reach === 'approval') {
    const held = [{ kind: 'server', name: machine.name }];
    const word = await approvalFor(projectId, held, decision.act);
    if (word)
      return { state, note: `approved by a person's word, message ${word.messageId}`, word };
    await keepHeldAct(projectId, decision.act, held, `server.access.${kind}`);
    const record = `POST /api/projects/${projectId}/support/tier-approvals { rid, thread, message, act: "${decision.act}", resource: { kind: "server", name: "${machine.name}" } }`;
    return {
      state: null,
      note: `the project's tier policy holds an agent's ${decision.act} on ${decision.tier} tier for a person: ask an approver of ${machine.name} in the room for their word naming it, record it at ${record}, then ask again; never send them to a page`,
    };
  }
  return {
    state,
    note: `the project's tier policy lets an agent ${decision.act} on ${decision.tier} tier, so no approval waits behind this ${kind}`,
  };
}

export async function recordGrantedAccess(
  projectId: string,
  row: GrantRow,
  approverId: string | null,
  word?: Word,
): Promise<void> {
  const machine = { name: row.serverName, environment: row.environment };
  const decision = await decisionOf(projectId, machine, row.kind);
  const scope = row.scope as { database?: unknown; apps?: unknown };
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
      ...(typeof scope.database === 'string' ? { database: scope.database } : {}),
      ...(Array.isArray(scope.apps) ? { apps: scope.apps.join(', ') } : {}),
      ...(word ? approvalDetail(word) : approverId ? { approvedBy: approverId } : {}),
    },
  });
}
