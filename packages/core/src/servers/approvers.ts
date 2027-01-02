// The per-machine approver set (ISS-1868, REQ-126 BC-6): a machine may name the users who alone decide
// its approvals. A holder of servers.approve outside the set is refused naming the machine and who may decide; a machine with NO set
// refuses every approval by name, an agent's included, until a project admin names an approver
// (ISS-1847, roto's policy): no one approves a person's production write by default. Reads the set from the table, so a view that hides it
// from another project cannot hide it from the check.

import type { ServerEnvironment } from '@forge/contracts/servers';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { serverCommands, servers } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import { actorFor, can, projectResource } from '../permissions/index.js';
import {
  approvalDetail,
  approvalFor,
  keepHeldAct,
  recordProductionAct,
  type TierDecision,
  tierActRefusal,
} from '../project-config/index.js';
import { strictestOf } from './access-tier.js';
import { liftRefusal, noApproverRefusal, notInSetRefusal } from './rules.js';

/** The set of a machine by id: empty when it names none or is gone. */
async function setsOf(serverIds: string[]): Promise<{ name: string; approverIds: string[] }[]> {
  if (serverIds.length === 0) return [];
  return db
    .select({ name: servers.name, approverIds: servers.approverIds })
    .from(servers)
    .where(inArray(servers.id, serverIds));
}

async function namesOf(approverIds: string[]): Promise<string[]> {
  const rows = await db
    .select({ id: users.id, name: users.displayName, email: users.email })
    .from(users)
    .where(inArray(users.id, approverIds));
  const names = new Map(rows.map((u) => [u.id, u.name ?? u.email]));
  return approverIds.map((id) => names.get(id) ?? 'a removed account');
}

/** A refusal when any of these machines names no set, or a set that leaves `userId` out; null when none does. */
export async function approverFault(
  serverIds: (string | null)[],
  userId: string | null,
): Promise<Refusal | null> {
  const ids = serverIds.filter((x): x is string => x !== null);
  for (const m of await setsOf(ids)) {
    if (m.approverIds.length === 0) return noApproverRefusal(m.name);
    if (userId === null || !m.approverIds.includes(userId)) {
      return notInSetRefusal(m.name, await namesOf(m.approverIds));
    }
  }
  return null;
}

export async function orderApproverFault(
  projectId: string,
  commandId: string,
  userId: string,
): Promise<Refusal | null> {
  const [row] = await db
    .select({ serverId: serverCommands.serverId })
    .from(serverCommands)
    .where(and(eq(serverCommands.projectId, projectId), eq(serverCommands.id, commandId)));
  return row ? approverFault([row.serverId], userId) : null;
}

/** One history row for a change of a machine's set: who changed it, and the set before and after. */
export async function recordSetChange(
  machine: { id: string; projectId: string; name: string; environment: 'dev' | 'stg' | 'prod' },
  by: { id: string; agency: 'human' | 'agent' },
  before: string[],
  after: string[],
): Promise<void> {
  const now = new Date();
  await db.insert(serverCommands).values({
    projectId: machine.projectId,
    serverId: machine.id,
    serverName: machine.name,
    environment: machine.environment,
    action: 'set_approvers',
    params: {},
    state: 'succeeded',
    mode: 'approved',
    actorId: by.id,
    actorAgency: by.agency,
    before: { approverIds: before },
    after: { approverIds: after },
    result:
      after.length === 0
        ? 'approver set cleared; no one may approve on this machine until an approver is named'
        : `approver set is now ${after.length} user(s)`,
    decidedAt: now,
    finishedAt: now,
  });
}

/** One history row for a change of a machine's standing full rights: who changed it, and the flag before and after. */
export async function recordStandingChange(
  machine: { id: string; projectId: string; name: string; environment: 'dev' | 'stg' | 'prod' },
  by: { id: string; agency: 'human' | 'agent' },
  before: boolean,
  after: boolean,
): Promise<void> {
  const now = new Date();
  await db.insert(serverCommands).values({
    projectId: machine.projectId,
    serverId: machine.id,
    serverName: machine.name,
    environment: machine.environment,
    action: 'set_standing',
    params: {},
    state: 'succeeded',
    mode: 'approved',
    actorId: by.id,
    actorAgency: by.agency,
    before: { standingFullRights: before },
    after: { standingFullRights: after },
    result: after
      ? 'standing full rights declared for the one project this machine holds'
      : 'standing full rights removed',
    decidedAt: now,
    finishedAt: now,
  });
}

type Machine = { id: string; projectId: string; name: string; environment: ServerEnvironment };
type Caller = { id: string; agency: 'human' | 'agent' };

export function liftsApproval(
  machine: Pick<Machine, 'environment'>,
  from: ServerEnvironment | null,
  to: ServerEnvironment | null,
): boolean {
  const waited = from === null || from === 'prod';
  return machine.environment === 'prod' && waited && to !== null && to !== 'prod';
}

export const lowerDecision = (machine: Machine, lifts: boolean) =>
  strictestOf(
    machine.projectId,
    {
      kind: 'server',
      name: lifts ? machine.name : null,
      serverEnvironment: lifts ? machine.environment : 'prod',
    },
    ['write', 'configure'],
  );

export const lowerGrantors = (machine: Pick<Machine, 'name'>) =>
  `a holder of servers.approve named in ${machine.name}'s approver set`;

export async function recordLowering(
  machine: Machine,
  decision: TierDecision,
  change: { service: string; to: ServerEnvironment },
  by: Caller,
  word?: { approvedBy: string; messageId: string } | null,
): Promise<void> {
  await recordProductionAct({
    projectId: machine.projectId,
    tier: decision.tier,
    act: decision.act,
    door: 'server.set_service_environment',
    resource: { kind: 'server', name: machine.name },
    userId: by.id,
    agency: by.agency,
    personAct: true,
    detail: {
      service: change.service,
      environment: change.to,
      ...(word ? approvalDetail(word) : {}),
    },
  });
}

async function personLiftFault(
  machine: Machine,
  change: { service: string; to: ServerEnvironment },
  decision: TierDecision,
  by: Caller,
): Promise<Refusal | null> {
  const holds = await can(
    actorFor(by.id, by.agency),
    'servers.approve',
    projectResource(machine.projectId),
  );
  const outside = holds ? await approverFault([machine.id], by.id) : null;
  if (holds && !outside) return null;
  const word = decision.reach === 'approval' ? decision.act : null;
  const refusal = liftRefusal(change.service, machine.name, change.to, word);
  return outside ? { ...refusal, detail: `${refusal.detail}. ${outside.detail}` } : refusal;
}

/** Lifting a prod machine's service lower goes through where the tier policy lets it, or an approver's word or own decision does; each is recorded. */
export async function liftFault(
  machine: Machine,
  service: string,
  to: ServerEnvironment,
  by: Caller,
): Promise<Refusal | null> {
  const decision = await lowerDecision(machine, true);
  const held = [{ kind: 'server', name: machine.name }];
  const word =
    decision.reach === 'approval' ? await approvalFor(machine.projectId, held, decision.act) : null;
  const fault =
    decision.reach === 'allow' || word
      ? null
      : by.agency === 'agent'
        ? tierActRefusal(decision, lowerGrantors(machine))
        : await personLiftFault(machine, { service, to }, decision, by);
  if (!fault) {
    await recordLowering(machine, decision, { service, to }, by, word);
    return null;
  }
  if (decision.reach === 'approval') {
    await keepHeldAct(machine.projectId, decision.act, held, 'server.set_service_environment');
  }
  return fault;
}
