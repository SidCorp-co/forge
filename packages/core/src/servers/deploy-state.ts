// What an operations room reads of a server-agent project's services (ISS-2095 c3); it writes no row.

import type { ServerCommandView, ServerEnvironment } from '@forge/contracts/servers';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands } from '../db/schema-servers.js';
import { viewsOf } from './command-views.js';
import { serversOfProject } from './read.js';

const DEPLOY_ACTIONS = ['deploy', 'restart', 'rollback'] as const;

type Shown = Pick<
  ServerCommandView,
  'action' | 'state' | 'mode' | 'createdAt' | 'finishedAt' | 'result' | 'after'
>;

export type ServiceDeployState = {
  via: 'server';
  server: string;
  service: string;
  environment: ServerEnvironment;
  agent: { online: boolean; seenAt: string | null };
  lastDeploy: Shown | null;
  lastStatus: Shown | null;
};

const shown = (v: ServerCommandView | undefined): Shown | null =>
  v
    ? {
        action: v.action,
        state: v.state,
        mode: v.mode,
        createdAt: v.createdAt,
        finishedAt: v.finishedAt,
        result: v.result,
        after: v.after,
      }
    : null;

async function newestOf(projectId: string, actions: readonly string[]) {
  const rows = await db
    .selectDistinctOn([serverCommands.serverName, serverCommands.serviceName])
    .from(serverCommands)
    .where(
      and(
        eq(serverCommands.projectId, projectId),
        inArray(serverCommands.action, actions as (typeof serverCommands.action._.data)[]),
        sql`${serverCommands.serviceName} IS NOT NULL`,
      ),
    )
    .orderBy(serverCommands.serverName, serverCommands.serviceName, desc(serverCommands.createdAt));
  const views = await viewsOf(rows);
  return new Map(views.map((v) => [`${v.server}\u0000${v.service}`, v]));
}

export async function serviceDeployStates(projectId: string): Promise<ServiceDeployState[]> {
  const machines = await serversOfProject(projectId);
  const own = machines.flatMap((m) =>
    m.services.filter((s) => s.projectId === projectId).map((s) => ({ m, s })),
  );
  if (own.length === 0) return [];
  const [deploys, statuses] = await Promise.all([
    newestOf(projectId, DEPLOY_ACTIONS),
    newestOf(projectId, ['status']),
  ]);
  return own.map(({ m, s }) => {
    const key = `${m.name}\u0000${s.name}`;
    return {
      via: 'server' as const,
      server: m.name,
      service: s.name,
      environment: s.environment ?? m.environment,
      agent: { online: m.agentHeld, seenAt: m.agentSeenAt },
      lastDeploy: shown(deploys.get(key)),
      lastStatus: shown(statuses.get(key)),
    };
  });
}
