// Lowering a service from prod waits for approval only where the tier policy holds it, an agent's or a person's own (ISS-2280, ISS-2418).

import type {
  ServerCommandView,
  ServerEnvironment,
  ServerServiceView,
} from '@forge/contracts/servers';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands, serverServices } from '../db/schema-servers.js';
import { readTierFacts, tierActRefusal } from '../project-config/index.js';
import { listProjectHeads } from '../projects/index.js';
import { serviceActions } from './approval.js';
import {
  liftFault,
  liftsApproval,
  lowerDecision,
  lowerGrantors,
  recordLowering,
} from './approvers.js';
import { viewsOf } from './command-views.js';
import {
  notWaitingRefusal,
  sameServiceEnvironmentRefusal,
  serviceUnknownRefusal,
} from './rules.js';
import { resolveOwnMachine, type ServerOutcome } from './service.js';

async function recordServiceEnvironment(
  machine: { id: string; projectId: string; name: string; environment: 'dev' | 'stg' | 'prod' },
  service: { name: string; environment: 'dev' | 'stg' | 'prod' | null },
  by: { id: string; agency: 'human' | 'agent' },
  to: 'dev' | 'stg' | 'prod',
  state: 'succeeded' | 'waiting_approval',
) {
  const now = new Date();
  const done = state === 'succeeded';
  const [row] = await db
    .insert(serverCommands)
    .values({
      projectId: machine.projectId,
      serverId: machine.id,
      serverName: machine.name,
      serviceName: service.name,
      environment: machine.environment,
      serviceEnvironment: service.environment,
      action: 'set_service_environment',
      params: { environment: to },
      state,
      mode: done ? 'immediate' : 'approved',
      actorId: by.id,
      actorAgency: by.agency,
      before: { environment: service.environment ?? 'unknown' },
      after: done ? { environment: to } : null,
      result: done ? `service environment is now ${to}` : null,
      decidedAt: done ? now : null,
      finishedAt: done ? now : null,
    })
    .returning();
  if (!row) throw new Error('a service environment history insert returned no row');
  return row;
}

export async function setServiceEnvironment(
  machineProjectId: string,
  machine: string,
  service: string,
  environment: ServerEnvironment,
  by: { id: string; agency: 'human' | 'agent' },
): Promise<ServerOutcome<{ service: ServerServiceView } | { command: ServerCommandView }>> {
  const found = await resolveOwnMachine(machineProjectId, machine);
  if (!found.ok) return found;
  const held = found.server.services.find((v) => v.name === service);
  if (!held) {
    const [head] = await listProjectHeads([machineProjectId]);
    const slug = head?.slug ?? machineProjectId;
    return { ok: false, refusals: [serviceUnknownRefusal(service, machine, slug)] };
  }
  if (held.environment === environment) {
    return { ok: false, refusals: [sameServiceEnvironmentRefusal(service, environment)] };
  }
  const lifts = liftsApproval(found.server, held.environment, environment);
  const agent = by.agency === 'agent';
  const lowers = lifts || held.environment === 'prod';
  const decision = lowers ? await lowerDecision(found.server, lifts) : null;
  if (agent && decision?.reach === 'refuse') {
    return { ok: false, refusals: [tierActRefusal(decision, lowerGrantors(found.server))] };
  }
  // a person's lift is decided and recorded by liftFault: the policy, an approver's word or their own decision
  const personLifts = lifts && !agent;
  if (personLifts) {
    const fault = await liftFault(found.server, service, environment, by);
    if (fault) return { ok: false, refusals: [fault] };
  }
  const waits = decision !== null && decision.reach !== 'allow' && !personLifts;
  if (waits) {
    const row = await recordServiceEnvironment(
      found.server,
      held,
      by,
      environment,
      'waiting_approval',
    );
    return { ok: true, command: (await viewsOf([row]))[0] as ServerCommandView };
  }
  await db.update(serverServices).set({ environment }).where(eq(serverServices.id, held.id));
  await recordServiceEnvironment(found.server, held, by, environment, 'succeeded');
  if (decision && !personLifts) {
    await recordLowering(found.server, decision, { service, to: environment }, by);
  }
  const facts = await readTierFacts(held.projectId);
  return {
    ok: true,
    service: {
      ...held,
      environment,
      actions: serviceActions(facts, found.server, environment),
    },
  };
}

/** Claim the waiting row and lower the service in one transaction, so a reject beside it changes neither. */
export async function applyServiceEnvironment(
  row: typeof serverCommands.$inferSelect,
  approverId: string,
  note: string | undefined,
  now: Date,
): Promise<ServerOutcome<{ command: ServerCommandView }>> {
  const environment = row.params.environment as ServerEnvironment;
  const out = await db.transaction(async (tx) => {
    const [held] = await tx
      .select({ id: serverServices.id })
      .from(serverServices)
      .where(
        and(
          eq(serverServices.serverId, row.serverId as string),
          eq(serverServices.name, row.serviceName as string),
        ),
      )
      .for('update');
    if (!held) {
      return {
        refusal: serviceUnknownRefusal(row.serviceName ?? '', row.serverName, row.projectId),
      };
    }
    const [done] = await tx
      .update(serverCommands)
      .set({
        state: 'succeeded',
        mode: 'approved',
        approverId,
        decisionNote: note ?? null,
        decidedAt: now,
        finishedAt: now,
        after: { environment },
        result: `service environment is now ${environment}`,
      })
      .where(and(eq(serverCommands.id, row.id), eq(serverCommands.state, 'waiting_approval')))
      .returning();
    if (!done) return { refusal: notWaitingRefusal(row.id, 'decided') };
    await tx.update(serverServices).set({ environment }).where(eq(serverServices.id, held.id));
    return { done };
  });
  if ('refusal' in out) return { ok: false, refusals: [out.refusal] };
  return { ok: true, command: (await viewsOf([out.done]))[0] as ServerCommandView };
}
