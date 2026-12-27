// Lowering a service from prod is a command waiting for approval, applied by the approval (ISS-2280).

import type {
  ServerCommandView,
  ServerEnvironment,
  ServerServiceView,
} from '@forge/contracts/servers';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands, serverServices } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import { readTierFacts } from '../project-config/index.js';
import { listProjectHeads } from '../projects/index.js';
import { serviceActions } from './approval.js';
import { viewsOf } from './command-views.js';
import { sameServiceEnvironmentRefusal, serviceUnknownRefusal } from './rules.js';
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
  if (held.environment === 'prod') {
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

export async function applyServiceEnvironment(
  row: typeof serverCommands.$inferSelect,
): Promise<{ refusal: Refusal } | { set: { after: Record<string, unknown>; result: string } }> {
  const environment = row.params.environment as ServerEnvironment;
  const [held] = await db
    .update(serverServices)
    .set({ environment })
    .where(
      and(
        eq(serverServices.serverId, row.serverId as string),
        eq(serverServices.name, row.serviceName as string),
      ),
    )
    .returning({ id: serverServices.id });
  if (!held) {
    const gone = serviceUnknownRefusal(row.serviceName ?? '', row.serverName, row.projectId);
    return { refusal: gone };
  }
  return { set: { after: { environment }, result: `service environment is now ${environment}` } };
}
