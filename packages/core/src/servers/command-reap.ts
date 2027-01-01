// ISS-1847, ISS-2417: a lapsed claim, an order no live agent reaches and one never claimed are closed failed, on a read or the minute timer.

import { and, eq, lt, type SQL } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands } from '../db/schema-servers.js';
import { logger } from '../lib/logger.js';
import { listProjectHeads } from '../projects/index.js';
import type { Timer } from '../schedules/index.js';
import { lastClaimOn } from './agent-heartbeat.js';
import { holderMayRun, lastReach, reaches, reachOf, servedBy } from './agent-reach.js';
import { serverNamed } from './read.js';
import {
  claimCutoff,
  LEASE_COMMAND_RESULT,
  noAgentDetail,
  UNCLAIMED_COMMAND_RESULT,
  unclaimedCutoff,
} from './rules.js';

type Row = typeof serverCommands.$inferSelect;

export const UNREACHED_AFTER_MS = 2 * 60 * 1000;

async function unreachedResult(row: Row, now: Date): Promise<string | null> {
  const reach = await reachOf(row.serverName, row.serviceName, row.projectId);
  const holderRuns = holderMayRun(row.action, row.params);
  if (reach && reaches(reach, holderRuns, now)) return null;
  const machine = await serverNamed(row.serverName);
  if (!reach || !machine) {
    return `machine ${row.serverName} is no longer declared, so no infra agent runs this command`;
  }
  const [head] = await listProjectHeads([row.projectId]);
  const seen = { ...machine, agentSeenAt: lastReach(reach, holderRuns) };
  const order = {
    service: row.serviceName ?? row.serverName,
    projectSlug: head?.slug ?? row.projectId,
    holderRuns,
  };
  const lastClaim = await lastClaimOn(row.serverName);
  return `SERVER_NO_INFRA_AGENT: ${noAgentDetail(seen, lastClaim, order, 'this command did not run')}`;
}

async function failed(id: string, result: string, state: 'running' | 'approved', now: Date) {
  const done = await db
    .update(serverCommands)
    .set({ state: 'failed', result, finishedAt: now })
    .where(and(eq(serverCommands.id, id), eq(serverCommands.state, state)))
    .returning({ id: serverCommands.id });
  return done.length;
}

export async function reapStaleCommands(
  projectId: string | null,
  now: Date = new Date(),
  held = false,
): Promise<number> {
  const scope: SQL | undefined =
    projectId === null
      ? undefined
      : held
        ? servedBy(projectId)
        : eq(serverCommands.projectId, projectId);
  let reaped = 0;
  const lapsed = await db
    .select({ id: serverCommands.id })
    .from(serverCommands)
    .where(
      and(
        scope,
        eq(serverCommands.state, 'running'),
        lt(serverCommands.claimedAt, claimCutoff(now)),
      ),
    );
  for (const row of lapsed) reaped += await failed(row.id, LEASE_COMMAND_RESULT, 'running', now);
  const waiting = await db
    .select()
    .from(serverCommands)
    .where(and(scope, eq(serverCommands.state, 'approved')));
  for (const row of waiting) {
    const since = row.decidedAt?.getTime() ?? now.getTime();
    const judged = since <= now.getTime() - UNREACHED_AFTER_MS;
    const unreached = judged ? await unreachedResult(row, now) : null;
    const late = row.decidedAt !== null && row.decidedAt < unclaimedCutoff(now);
    const result = unreached ?? (late ? UNCLAIMED_COMMAND_RESULT : null);
    if (result) reaped += await failed(row.id, result, 'approved', now);
  }
  return reaped;
}

export const orderReapTimer: Timer = {
  kind: 'cluster',
  name: 'servers.order-reap',
  cron: '* * * * *',
  run: async () => {
    const reaped = await reapStaleCommands(null);
    if (reaped > 0) logger.info({ reaped }, 'servers.order-reap: closed lapsed orders');
  },
};
