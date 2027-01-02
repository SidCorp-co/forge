// Approval (ISS-2280, ISS-2402 c6): a service environment adds to its machine tier, or lifts it where an approver declared it so.

import {
  SERVER_READ_ACTIONS,
  type ServerActionEntry,
  type ServerCommandRequest,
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
import { and, asc, eq, sql } from 'drizzle-orm';
import { currentPatScope } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import { serverCommands } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import {
  approvalDetail,
  approvalForOrder,
  keepHeldAct,
  readTierFacts,
  recordProductionAct,
  type TierDecision,
  tierActRefusal,
  tierDecisionFrom,
} from '../project-config/index.js';
import { argvReads } from './exec-argv.js';

const ITS_OWN_TIER: readonly string[] = ['deploy', 'restart'];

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
  machineEnvironment: ServerEnvironment,
): { refusal: Refusal } | { entry: ServerActionEntry } {
  const declaredLower =
    machineEnvironment === 'prod' &&
    service !== null &&
    service !== 'prod' &&
    ITS_OWN_TIER.includes(entry.action) &&
    machine.reach !== 'refuse';
  if (declaredLower) {
    const theirs = facts.allows[SERVER_ENVIRONMENT_TIER[service] ?? 'production'].write;
    if (theirs !== 'refuse') {
      return { entry: { ...entry, needsApproval: theirs === 'approval' } };
    }
  }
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
    const reached = orderReach(facts, machine, entry, service, server.environment);
    return 'refusal' in reached ? [] : [reached.entry];
  });
}

export async function recordApprovedOrder(input: {
  projectId: string;
  decision: TierDecision;
  route: { state: string };
  request: { action: string };
  server: { name: string };
  service: { name: string };
  actor: { id: string; agency: 'human' | 'agent' };
}): Promise<void> {
  if (input.route.state !== 'approved') return;
  await recordProductionAct({
    projectId: input.projectId,
    tier: input.decision.tier,
    act: input.decision.act,
    door: `server.${input.request.action}`,
    resource: { kind: 'server', name: input.server.name },
    userId: input.actor.id,
    agency: input.actor.agency,
    detail: { service: input.service.name },
  });
}

type CommandRow = typeof serverCommands.$inferSelect;
export type OrderWord = { approvedBy: string; messageId: string };

export const ordererToken = (actorId: string) => {
  const scope = currentPatScope();
  return scope?.userId === actorId ? scope.tokenId : null;
};

type Order = {
  actor: { id: string };
  server: { name: string };
  service: { name: string };
  request: { action: string };
  params: Record<string, unknown>;
};

/**
 * ISS-2418 c4: a person's word decides the one held order it answered, the same order ordered again;
 * a word on the machine opens no other order on it, and it decides that order once.
 */
export async function wordedOrder(projectId: string, route: { state: string }, order: Order) {
  if (route.state !== 'waiting_approval') return null;
  for (const twin of await waitingTwins(projectId, order)) {
    const word = await approvalForOrder(projectId, twin.id);
    if (word) return { word, approver: { id: word.approvedBy, agency: 'human' as const }, twin };
  }
  return null;
}

async function waitingTwins(projectId: string, order: Order): Promise<CommandRow[]> {
  return db
    .select()
    .from(serverCommands)
    .where(
      and(
        eq(serverCommands.projectId, projectId),
        eq(serverCommands.state, 'waiting_approval'),
        eq(serverCommands.actorId, order.actor.id),
        eq(serverCommands.serverName, order.server.name),
        eq(serverCommands.serviceName, order.service.name),
        sql`${serverCommands.action} = ${order.request.action}`,
        sql`${serverCommands.params} = ${JSON.stringify(order.params)}::jsonb`,
      ),
    )
    .orderBy(asc(serverCommands.createdAt))
    .limit(20);
}

/** A held order is kept as the act a person's word answers, naming the order (ISS-2418 c4). */
export async function holdForWord(projectId: string, row: CommandRow, act: TierDecision['act']) {
  if (row.state !== 'waiting_approval') return;
  const held = [{ kind: 'server', name: row.serverName }];
  await keepHeldAct(projectId, act, held, `server.${row.action}`, row.id);
}

export const wordRefused = (refusals: Refusal[], id: string): Refusal[] =>
  refusals.map((r) => ({
    ...r,
    detail: `${r.detail}. The word recorded for this machine did not decide order ${id}, which waits for a person's decision`,
  }));

export async function recordDecidedOrder(
  projectId: string,
  row: CommandRow,
  approverId: string,
  word?: OrderWord,
): Promise<void> {
  const request = { server: row.serverName, action: row.action, params: row.params };
  const reads =
    (SERVER_READ_ACTIONS as readonly string[]).includes(row.action) ||
    (row.action === 'exec' && argvReads(request as ServerCommandRequest));
  const decision = tierDecisionFrom(
    await readTierFacts(projectId),
    { kind: 'server', name: row.serverName, serverEnvironment: row.environment },
    reads ? 'read' : 'write',
  );
  await recordProductionAct({
    projectId,
    tier: decision.tier,
    act: decision.act,
    door: `server.${row.action}`,
    resource: { kind: 'server', name: row.serverName },
    userId: row.actorId,
    agency: row.actorAgency,
    tokenId: row.actorTokenId,
    detail: {
      service: row.serviceName,
      command: row.id,
      ...(word ? approvalDetail(word) : { approvedBy: approverId }),
    },
  });
}
