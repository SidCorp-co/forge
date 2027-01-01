// ISS-2417: an order is run by its service's own project's agent, or by the machine's project's agent unless it hands secrets or relays a grant.

import type { ServerServiceView, ServerView } from '@forge/contracts/servers';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands, serverServices, servers } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import { lastClaimOn } from './agent-heartbeat.js';
import { orderSecretRefs } from './order-secrets.js';
import { AGENT_HELD_MS, noAgentDetail } from './rules.js';

const RELAYED = ['broker_deploy', 'broker_logs'];

export const holderMayRun = (action: string, params: unknown): boolean =>
  !RELAYED.includes(action) && orderSecretRefs(action, params).length === 0;

export type Reach = { own: Date | null; holder: Date | null; machineSince: Date };

export async function reachOf(
  serverName: string,
  serviceName: string | null,
  projectId: string,
): Promise<Reach | null> {
  const [row] = await db
    .select({
      holder: servers.holderSeenAt,
      machineSince: servers.createdAt,
      own: sql<Date | null>`(SELECT max(${serverServices.agentSeenAt}) FROM ${serverServices}
        WHERE ${serverServices.serverId} = ${servers.id} AND ${serverServices.projectId} = ${projectId}
          AND (${serviceName}::text IS NULL OR ${serverServices.name} = ${serviceName}))`.mapWith(
        (v) => (v ? new Date(v) : null),
      ),
    })
    .from(servers)
    .where(eq(servers.name, serverName));
  return row ?? null;
}

const fresh = (at: Date | null, now: Date) =>
  at !== null && at.getTime() > now.getTime() - AGENT_HELD_MS;

export const reaches = (reach: Reach, holderRuns: boolean, now: Date): boolean =>
  fresh(reach.own, now) ||
  (holderRuns && fresh(reach.holder, now)) ||
  fresh(reach.machineSince, now);

export function lastReach(reach: Reach, holderRuns: boolean): string | null {
  const seen = [reach.own, holderRuns ? reach.holder : null].filter((d): d is Date => d !== null);
  const newest = seen.sort((a, b) => b.getTime() - a.getTime())[0];
  return newest ? newest.toISOString() : null;
}

export function heldForOthers(projectId: string, now: Date): SQL {
  const quiet = new Date(now.getTime() - AGENT_HELD_MS).toISOString();
  return sql`EXISTS (SELECT 1 FROM ${servers} JOIN ${serverServices} ON ${serverServices.serverId} = ${servers.id}
    WHERE ${servers.projectId} = ${projectId} AND ${servers.name} = ${serverCommands.serverName}
      AND ${serverServices.name} = ${serverCommands.serviceName}
      AND ${serverServices.projectId} = ${serverCommands.projectId}
      AND (${serverServices.agentSeenAt} IS NULL OR ${serverServices.agentSeenAt} <= ${quiet}::timestamptz))`;
}

export function servedBy(projectId: string): SQL {
  return sql`(${serverCommands.projectId} = ${projectId} OR EXISTS (SELECT 1 FROM ${servers}
    JOIN ${serverServices} ON ${serverServices.serverId} = ${servers.id}
    WHERE ${servers.projectId} = ${projectId} AND ${servers.name} = ${serverCommands.serverName}
      AND ${serverServices.name} = ${serverCommands.serviceName}
      AND ${serverServices.projectId} = ${serverCommands.projectId}))`;
}

export async function servedRow(projectId: string, id: string) {
  const [row] = await db
    .select()
    .from(serverCommands)
    .where(and(eq(serverCommands.id, id), servedBy(projectId)));
  return row ?? null;
}

export function ownAgentOnlyRefusal(id: string, server: string): Refusal {
  return {
    code: 'SERVER_ORDER_OWN_AGENT_ONLY',
    path: '/command',
    detail: `command ${id} hands its project's secrets or relays its access grant, so only an agent of that project runs it, never the agent of the project responsible for ${server}; it stays for that agent`,
  };
}

/** No live agent would take the order: neither its service's own project's, nor, where it may, the machine's (ISS-2417). */
export async function unreachedFault(
  projectId: string,
  server: ServerView,
  service: ServerServiceView,
  action: string,
  params: Record<string, unknown>,
  now: Date,
): Promise<Refusal | null> {
  const reach = await reachOf(server.name, service.name, projectId);
  const holderRuns = holderMayRun(action, params);
  if (reach && reaches(reach, holderRuns, now)) return null;
  const seen = { ...server, agentSeenAt: reach ? lastReach(reach, holderRuns) : null };
  const order = { service: service.name, projectSlug: service.projectSlug, holderRuns };
  const detail = noAgentDetail(seen, await lastClaimOn(server.name), order);
  return { code: 'SERVER_NO_INFRA_AGENT', path: '/server', detail };
}
