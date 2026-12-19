// The broker relay (ISS-1960 under ISS-1847, REQ-126 BC-28): the master of a project that holds an
// active `app_token` grant deploys or reads the logs of a named app THROUGH CORE, as itself. Core
// checks the grant (active, its grantee, the app in its scope, the verb in its operations) and refuses
// by name BEFORE anything is queued; it then queues the call on the command queue the infra agent
// already polls (`broker_deploy` / `broker_logs`, never offered by the command door), the agent
// re-checks the call against its own record, runs it and reports, and the reply returns here. No
// per-call approval (the grant was approved once), no port on the host, and no credential exists to
// cross hosts: the grant is the capability, and its revoke ends it in core and in the agent.

import {
  SERVER_APP_OPERATIONS,
  SERVER_BROKER_TAIL,
  type ServerAppOperation,
  type ServerBrokerCallView,
} from '@forge/contracts/servers';
import { and, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { type serverAccessGrants, serverCommands } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import { rowOf as grantRowOf, stateOf } from './access-rows.js';
import type { CommandActor } from './commands.js';
import { withheldText } from './report-shapes.js';
import { resolveServer, type ServerOutcome } from './service.js';

const at = (code: string, path: string, detail: string): Refusal => ({ code, path, detail });

/** How long a call waits for the agent's reply before it answers as still waiting. */
export const BROKER_WAIT_MS = 45_000;
const POLL_MS = 400;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type BrokerCall = {
  projectId: string;
  actor: CommandActor;
  grantId: string;
  app: string;
  operation: ServerAppOperation;
  tail?: number | undefined;
};

/** The refusal for a call the grant does not let through, or null: checked before anything is queued. */
export function brokerGrantRefusal(
  row: typeof serverAccessGrants.$inferSelect | null,
  call: Pick<BrokerCall, 'grantId' | 'app' | 'operation'> & { actorId: string },
  now: Date,
): Refusal | null {
  if (!row) {
    return at(
      'AGENT_BROKER_GRANT_UNKNOWN',
      '/grantId',
      `this project has no access grant ${call.grantId}; GET /api/projects/<id>/servers/access-grants?mine=true lists the ones you hold`,
    );
  }
  if (row.kind !== 'app_token') {
    return at(
      'AGENT_BROKER_GRANT_NOT_APP_TOKEN',
      '/grantId',
      `access grant ${call.grantId} is a ${row.kind}, not an app_token; only an app_token deploys or reads logs through the broker`,
    );
  }
  if (row.granteeId !== call.actorId) {
    return at(
      'AGENT_BROKER_GRANT_NOT_YOURS',
      '/grantId',
      `access grant ${call.grantId} is held by another account; a call is made by the grantee, under its own grant`,
    );
  }
  const state = stateOf(row, now);
  if (state === 'revoked') {
    return at(
      'AGENT_BROKER_GRANT_REVOKED',
      '/grantId',
      `access grant ${call.grantId} was revoked ${row.revokedAt?.toISOString()}; ask for a new app_token grant`,
    );
  }
  if (state === 'expired') {
    return at(
      'AGENT_BROKER_GRANT_EXPIRED',
      '/grantId',
      `access grant ${call.grantId} ended ${row.expiresAt.toISOString()}; ask for a new app_token grant`,
    );
  }
  if (state !== 'active') {
    return at(
      'AGENT_BROKER_GRANT_NOT_ACTIVE',
      '/grantId',
      `access grant ${call.grantId} is ${state}, not active: it is approved by a holder of servers.approve and issued by the infra agent before a call goes through it`,
    );
  }
  const scope = row.scope as { apps?: unknown; operations?: unknown };
  const apps = Array.isArray(scope.apps) ? (scope.apps as string[]) : [];
  if (!apps.includes(call.app)) {
    return at(
      'AGENT_BROKER_APP_DENIED',
      '/app',
      `grant ${call.grantId} is for ${apps.join(', ')} on ${row.serverName}, not ${call.app}; an app outside the grant is never reached, ask for a grant that names it`,
    );
  }
  const operations = Array.isArray(scope.operations)
    ? (scope.operations as string[])
    : [...SERVER_APP_OPERATIONS];
  if (!operations.includes(call.operation)) {
    return at(
      'AGENT_BROKER_OPERATION_DENIED',
      '/operation',
      `grant ${call.grantId} may ${operations.join(' and ')}; ${call.operation} is not one of them, and the broker does nothing else`,
    );
  }
  return null;
}

function viewOf(row: typeof serverCommands.$inferSelect, call: BrokerCall): ServerBrokerCallView {
  return {
    commandId: row.id,
    app: call.app,
    operation: call.operation,
    state: row.state,
    result:
      row.result === null
        ? null
        : withheldText(row.result, { action: row.action, field: 'result' }),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

/** A refused call is recorded once per (grant, app, operation, code) in this window (ISS-1964). */
export const BROKER_DENIED_WINDOW_MS = 60_000;
/** And at most this many refusals per account and project in that window, however many names it tries. */
export const BROKER_DENIED_CAP = 30;

/**
 * One history row for a call refused before anything was queued (ISS-1964): who asked, the grant it
 * named, the app and operation, the refusal code. A record, never a command: its action is
 * `broker_denied` and its state `rejected`, so the claim (which takes `approved` alone) can never
 * hand it to the agent, and it holds no handle, token or param value. A flood is bounded: one row
 * per distinct (grant, app, operation, code) per minute, and a cap per account per minute.
 */
export async function recordBrokerDenial(
  call: BrokerCall,
  refusal: Refusal,
  row: typeof serverAccessGrants.$inferSelect | null,
  now: Date,
): Promise<void> {
  if (!refusal.code.startsWith('AGENT_BROKER_')) return;
  const since = new Date(now.getTime() - BROKER_DENIED_WINDOW_MS);
  const mine = and(
    eq(serverCommands.projectId, call.projectId),
    eq(serverCommands.action, 'broker_denied'),
    gt(serverCommands.createdAt, since),
  );
  const [same] = await db
    .select({ id: serverCommands.id })
    .from(serverCommands)
    .where(
      and(
        mine,
        sql`${serverCommands.params}->>'grantId' = ${call.grantId}`,
        sql`${serverCommands.params}->>'app' = ${call.app}`,
        sql`${serverCommands.params}->>'operation' = ${call.operation}`,
        sql`${serverCommands.params}->>'code' = ${refusal.code}`,
      ),
    )
    .limit(1);
  if (same) return;
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(serverCommands)
    .where(and(mine, eq(serverCommands.actorId, call.actor.id)));
  if (n >= BROKER_DENIED_CAP) return;
  await db.insert(serverCommands).values({
    projectId: call.projectId,
    serverId: row?.serverId ?? null,
    // a grant core does not hold names no machine: the row says so instead of borrowing one
    serverName: row?.serverName ?? '(unknown grant)',
    environment: row?.environment ?? 'dev',
    action: 'broker_denied',
    params: {
      grantId: call.grantId,
      app: call.app,
      operation: call.operation,
      code: refusal.code,
    },
    state: 'rejected',
    mode: 'immediate',
    actorId: call.actor.id,
    actorAgency: call.actor.agency,
    result: `${refusal.code}: refused before anything was queued`,
    decidedAt: now,
    finishedAt: now,
  });
}

/** Queue one relayed call and wait for the agent's reply; still waiting after `waitMs`, it answers `waiting` and the call stays on the history. */
export async function relayBrokerCall(
  call: BrokerCall,
  now: Date = new Date(),
  waitMs: number = BROKER_WAIT_MS,
): Promise<ServerOutcome<{ call: ServerBrokerCallView }>> {
  const row = await grantRowOf(call.projectId, call.grantId);
  const refusal = brokerGrantRefusal(row, { ...call, actorId: call.actor.id }, now);
  if (refusal || !row) {
    await recordBrokerDenial(call, refusal as Refusal, row, now);
    return { ok: false, refusals: [refusal as Refusal] };
  }
  const found = await resolveServer(call.projectId, row.serverName, call.app);
  if (!found.ok) {
    for (const r of found.refusals) await recordBrokerDenial(call, r, row, now);
    return found;
  }
  if (!row.handle) {
    const noHandle = at(
      'AGENT_BROKER_GRANT_NOT_ACTIVE',
      '/grantId',
      `access grant ${call.grantId} holds no handle yet: the infra agent has not issued it`,
    );
    await recordBrokerDenial(call, noHandle, row, now);
    return { ok: false, refusals: [noHandle] };
  }
  const tail = call.operation === 'logs' ? (call.tail ?? SERVER_BROKER_TAIL.default) : undefined;
  const [queued] = await db
    .insert(serverCommands)
    .values({
      projectId: call.projectId,
      serverId: found.server.id,
      serverName: found.server.name,
      serviceName: found.service.name,
      environment: found.server.environment,
      action: call.operation === 'deploy' ? 'broker_deploy' : 'broker_logs',
      params: {
        grantId: call.grantId,
        handle: row.handle,
        app: call.app,
        ...(tail === undefined ? {} : { tail }),
      },
      state: 'approved',
      mode: 'approved',
      actorId: call.actor.id,
      actorAgency: call.actor.agency,
      decidedAt: now,
    })
    .returning();
  if (!queued) throw new Error('a broker call insert returned no row');
  const deadline = Date.now() + waitMs;
  let current = queued;
  while (current.state === 'approved' || current.state === 'running') {
    if (Date.now() >= deadline) break;
    await sleep(POLL_MS);
    const [again] = await db.select().from(serverCommands).where(eq(serverCommands.id, queued.id));
    if (again) current = again;
  }
  return { ok: true, call: viewOf(current, call) };
}
