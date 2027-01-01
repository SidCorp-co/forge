// The history ledger and the approval gate of infrastructure commands (ISS-1847, REQ-126 BC-4..7,
// BC-15, BC-25): a command is ordered, routed (at once, waiting for the approval permission holder,
// or under an Auto grant), claimed once by the infra agent under core's signature, and reported
// with what it saw before and after. Each command is one row, written in the order it happens.

import {
  SERVER_APPROVAL_ACTIONS,
  type ServerCommandClaimResponse,
  type ServerCommandReport,
  type ServerCommandRequest,
  type ServerCommandState,
  type ServerCommandView,
  type ServerServiceView,
  type ServerView,
  serverActionsOf,
} from '@forge/contracts/servers';
import { tierOfResource } from '@forge/contracts/tiers';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverAutoGrants, serverCommands, servers } from '../db/schema-servers.js';
import { env } from '../lib/env.js';
import type { Refusal } from '../lib/refusal.js';
import { readTierFacts, tierDecisionFrom } from '../project-config/index.js';
import { rowOf as accessRowOf } from './access-rows.js';
import { lastClaimOn, recordAgentHold } from './agent-heartbeat.js';
import {
  heldForOthers,
  holderMayRun,
  lastReach,
  ownAgentOnlyRefusal,
  reaches,
  reachOf,
  servedRow,
} from './agent-reach.js';
import { orderReach, recordApprovedOrder } from './approval.js';
import { approverFault } from './approvers.js';
import { brokerGrantRefusal } from './broker-relay.js';
import { cursorFor, cursorOf } from './command-cursor.js';
import { reapStaleCommands } from './command-reap.js';
import { beforeUnread, kindsOf, viewsOf } from './command-views.js';
import {
  composeServiceOwnerFault,
  prodServiceActFault,
  serviceOrderedFor,
  settleServiceRecord,
} from './compose-service.js';
import { dataReadFault } from './data-read-shape.js';
import { ARGV_ACTIONS, argvReads, argvRouted } from './exec-argv.js';
import { storedArgvDenial } from './exec-denylist.js';
import { grantFor } from './grant-cover.js';
import { machineStanding } from './machine-standing.js';
import { claimHandOver, cutHandedValues, orderSecretFault } from './order-secrets.js';
import { orderParamsFault } from './order-shapes.js';
import { fittedObject, withheldFailure, withheldObject, withheldText } from './report-shapes.js';
import {
  approvedThrough,
  commandUnknownRefusal,
  deployVersionRefusal,
  grantEndedRefusal,
  grantStateOf,
  LEASE_COMMAND_RESULT,
  noAgentDetail,
  notReadyRefusal,
  notRunningRefusal,
  notWaitingRefusal,
  paramsSizeFault,
  routeOf,
  selfApprovalRefusal,
  signatureMismatchRefusal,
  textSecretFault,
  unsupportedActionRefusal,
} from './rules.js';
import { resolveServer, type ServerOutcome } from './service.js';
import { applyServiceEnvironment } from './service-environment.js';
import { type SignedCommand, signatureMatches, signCommand } from './signature.js';
import { reportedOf, stdoutOrder } from './stdout-secret.js';

export type CommandActor = { id: string; agency: 'human' | 'agent' };

type Row = typeof serverCommands.$inferSelect;

function signedOf(row: Row): SignedCommand {
  return {
    id: row.id,
    projectId: row.projectId,
    serverName: row.serverName,
    environment: row.environment,
    action: row.action,
    params: row.params,
  };
}

/**
 * Every command of a project, newest first: who, when, the command, its result (BC-15). A machine's
 * responsible project also reads the commands other projects ran on it, since its page is that
 * machine's history; any other project reads only its own. An agent's pass lists its own orders and
 * those it runs for other projects on its machines (ISS-2417).
 */
export async function commandsOfProject(
  projectId: string,
  filter: {
    server?: string | undefined;
    state?: ServerCommandState | undefined;
    limit?: number | undefined;
    before?: string | undefined;
    pass?: boolean;
  } = {},
  now: Date = new Date(),
): Promise<{ commands: ServerCommandView[]; nextCursor: string | null }> {
  await reapStaleCommands(projectId, now, filter.pass);
  const limit = filter.limit ?? 50;
  const at = filter.before === undefined ? null : cursorOf(filter.before);
  if (filter.before !== undefined && !at)
    throw new Error('commandsOfProject: before was not checked by commandCursorRefusal');
  const found = await db
    .select({ row: serverCommands, stamp: sql<string>`${STAMP_US}` })
    .from(serverCommands)
    .where(
      and(
        or(
          eq(serverCommands.projectId, projectId),
          filter.pass
            ? heldForOthers(projectId, now)
            : sql`${serverCommands.serverName} IN (SELECT ${servers.name} FROM ${servers} WHERE ${servers.projectId} = ${projectId})`,
        ),
        filter.server ? eq(serverCommands.serverName, filter.server) : undefined,
        filter.state ? eq(serverCommands.state, filter.state) : undefined,
        at
          ? sql`(${serverCommands.createdAt}, ${serverCommands.id}) < (${at.stamp}::timestamptz, ${at.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(serverCommands.createdAt), desc(serverCommands.id))
    .limit(limit + 1);
  const page = found.slice(0, limit);
  const last = page[page.length - 1];
  const served = page
    .map((f) => f.row)
    .filter((r) => !filter.pass || r.projectId === projectId || holderMayRun(r.action, r.params));
  return {
    commands: await viewsOf(served),
    nextCursor: found.length > limit && last ? cursorFor(last.stamp, last.row.id) : null,
  };
}

/** A row's time to the microsecond as the database holds it: a JS Date keeps milliseconds, and a cursor cut there would skip the rows sharing one. */
const STAMP_US = sql`to_char(${serverCommands.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
async function rowOf(projectId: string, id: string): Promise<Row | null> {
  const [row] = await db
    .select()
    .from(serverCommands)
    .where(and(eq(serverCommands.projectId, projectId), eq(serverCommands.id, id)));
  return row ?? null;
}

/** No live agent would take the order: neither its service's own project's, nor, where it may, the machine's (ISS-2417). */
async function unreachedFault(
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

/** Order a command: resolved against the project's machines, routed, and written as one ledger row. */
export async function orderCommand(
  projectId: string,
  actor: CommandActor,
  request: ServerCommandRequest,
  now: Date = new Date(),
  declared: { readName?: string; approvedIn?: { id: string; approverId: string | null } } = {},
): Promise<ServerOutcome<{ command: ServerCommandView }>> {
  const facts = await readTierFacts(projectId);
  const off = await prodServiceActFault(projectId, request, facts);
  if (off) return { ok: false, refusals: [off] };
  const found = await resolveServer(projectId, request.server, serviceOrderedFor(request));
  if (!found.ok) return found;
  const { server, service } = found;
  const tier = tierOfResource(
    { kind: 'server', name: server.name, serverEnvironment: server.environment },
    facts,
  ).tier;
  const offered = serverActionsOf(server.kind, server.environment, facts.allows[tier]);
  const offeredEntry = argvRouted(
    offered.find((a) => a.action === request.action),
    request,
    facts.allows[tier].read,
  );
  if (!offeredEntry) {
    return {
      ok: false,
      refusals: [
        unsupportedActionRefusal(
          server.name,
          server.kind,
          request.action,
          offered.map((a) => a.action),
        ),
      ],
    };
  }
  const decision = tierDecisionFrom(
    facts,
    { kind: 'server', name: server.name, serverEnvironment: server.environment },
    offeredEntry.writes ? 'write' : 'read',
  );
  const reached = orderReach(
    facts,
    decision,
    offeredEntry,
    service.environment,
    server.environment,
  );
  if ('refusal' in reached) return { ok: false, refusals: [reached.refusal] };
  const { entry } = reached;
  const isApprovalAct =
    (SERVER_APPROVAL_ACTIONS as readonly string[]).includes(request.action) ||
    (ARGV_ACTIONS.includes(request.action) && !argvReads(request));
  const params = request.params ?? {};
  const stdout = stdoutOrder(projectId, request, params);
  if (stdout.refusal) return { ok: false, refusals: [stdout.refusal] };
  const versionFault = deployVersionRefusal(server.kind, request.action, params);
  if (versionFault) return { ok: false, refusals: [versionFault] };
  const fault =
    (await unreachedFault(projectId, server, service, request.action, params, now)) ??
    paramsSizeFault(params, 'params') ??
    dataReadFault(request.action, params) ??
    orderParamsFault(server.kind, request.action, params) ??
    (await composeServiceOwnerFault(projectId, server, service.name, request.action, params)) ??
    (await orderSecretFault(projectId, request.action, params)) ??
    (await stdout.fault(actor));
  if (fault) return { ok: false, refusals: [fault] };
  // an approval act, or an argv that can write, is never Auto: no grant is looked for
  const grant =
    entry.needsApproval && !isApprovalAct
      ? await grantFor(
          projectId,
          {
            serverId: server.id,
            server: server.name,
            service: service.name,
            environment: server.environment,
            action: request.action,
          },
          actor.id,
          now,
        )
      : null;
  const route = routeOf(entry, grant !== null, declared.approvedIn !== undefined);
  await recordApprovedOrder({ projectId, decision, route, request, server, service, actor });
  const [row] = await db
    .insert(serverCommands)
    .values({
      projectId,
      serverId: server.id,
      serverName: server.name,
      serviceName: service.name,
      environment: server.environment,
      serviceEnvironment: service.environment,
      action: request.action,
      params: stdout.params,
      state: route.state,
      mode: route.mode ?? 'approved',
      actorId: actor.id,
      actorAgency: actor.agency,
      grantId: grant?.id ?? null,
      readName: declared.readName ?? null,
      ...approvedThrough(declared.approvedIn),
      decidedAt: route.state === 'approved' ? now : null,
    })
    .returning();
  if (!row) throw new Error('a server command insert returned no row');
  const [command] = await viewsOf([row]);
  if (!command) throw new Error('a server command row has no view');
  return { ok: true, command };
}

async function decide(
  projectId: string,
  id: string,
  approver: CommandActor,
  decision: 'approved' | 'rejected',
  note: string | undefined,
  now: Date,
): Promise<ServerOutcome<{ command: ServerCommandView }>> {
  const leak = textSecretFault(note, '/note');
  if (leak) return { ok: false, refusals: [leak] };
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [commandUnknownRefusal(id)] };
  if (row.state !== 'waiting_approval') {
    return { ok: false, refusals: [notWaitingRefusal(id, row.state)] };
  }
  if (decision === 'approved' && row.actorId === approver.id && row.actorAgency === 'agent') {
    return { ok: false, refusals: [selfApprovalRefusal(id)] };
  }
  const outside = await approverFault([row.serverId], approver.id);
  if (outside) return { ok: false, refusals: [outside] };
  const denied = decision === 'approved' ? storedArgvDenial(row.action, row.params) : null;
  if (denied) return { ok: false, refusals: [denied] };
  // no machine runs a service environment change: the approval is what applies it
  if (row.action === 'set_service_environment' && decision === 'approved') {
    return applyServiceEnvironment(row, approver.id, note, now);
  }
  const [done] = await db
    .update(serverCommands)
    .set({
      state: decision,
      mode: 'approved',
      approverId: approver.id,
      decisionNote: note ?? null,
      decidedAt: now,
      finishedAt: decision === 'rejected' ? now : null,
    })
    .where(and(eq(serverCommands.id, id), eq(serverCommands.state, 'waiting_approval')))
    .returning();
  if (!done) {
    const again = await rowOf(projectId, id);
    return { ok: false, refusals: [notWaitingRefusal(id, again?.state ?? 'gone')] };
  }
  const [command] = await viewsOf([done]);
  if (!command) throw new Error('a decided command has no view');
  return { ok: true, command };
}

export const approveCommand = (
  projectId: string,
  id: string,
  approver: CommandActor,
  note?: string,
  now: Date = new Date(),
) => decide(projectId, id, approver, 'approved', note, now);

export const rejectCommand = (
  projectId: string,
  id: string,
  approver: CommandActor,
  note?: string,
  now: Date = new Date(),
) => decide(projectId, id, approver, 'rejected', note, now);

/**
 * The infra agent takes an approved command to run, once. A command ordered under an Auto grant is
 * run only while that grant is still active, so a revoke or an expiry between the order and the
 * claim stops it (BC-24); the command is then closed rejected, naming why.
 */
export async function claimCommand(
  projectId: string,
  id: string,
  now: Date = new Date(),
): Promise<ServerOutcome<ServerCommandClaimResponse>> {
  const row = await servedRow(projectId, id);
  if (!row) return { ok: false, refusals: [commandUnknownRefusal(id)] };
  if (row.state !== 'approved') return { ok: false, refusals: [notReadyRefusal(id, row.state)] };
  if (row.projectId !== projectId && !holderMayRun(row.action, row.params)) {
    return { ok: false, refusals: [ownAgentOnlyRefusal(id, row.serverName)] };
  }
  const denied = storedArgvDenial(row.action, row.params);
  if (denied) {
    await db
      .update(serverCommands)
      .set({ state: 'rejected', result: `${denied.code}: ${denied.detail}`, finishedAt: now })
      .where(and(eq(serverCommands.id, id), eq(serverCommands.state, 'approved')));
    return { ok: false, refusals: [denied] };
  }
  if (row.mode === 'auto') {
    const [grant] = row.grantId
      ? await db.select().from(serverAutoGrants).where(eq(serverAutoGrants.id, row.grantId))
      : [];
    if (!grant || grantStateOf(grant, now) !== 'active') {
      await db
        .update(serverCommands)
        .set({
          state: 'rejected',
          result: 'the Auto grant it was ordered under ended before the command was claimed',
          finishedAt: now,
        })
        .where(and(eq(serverCommands.id, id), eq(serverCommands.state, 'approved')));
      return { ok: false, refusals: [grantEndedRefusal(id)] };
    }
  }
  if (row.action === 'broker_deploy' || row.action === 'broker_logs') {
    // a relayed call runs only while its grant stands: a revoke or expiry between the queue and the claim stops it
    const given = row.params as { grantId?: unknown; app?: unknown };
    const grantId = typeof given.grantId === 'string' ? given.grantId : '';
    const refusal = brokerGrantRefusal(
      grantId ? await accessRowOf(row.projectId, grantId) : null,
      {
        grantId,
        app: typeof given.app === 'string' ? given.app : '',
        operation: row.action === 'broker_deploy' ? 'deploy' : 'logs',
        actorId: row.actorId ?? '',
      },
      now,
    );
    if (refusal) {
      await db
        .update(serverCommands)
        .set({ state: 'rejected', result: `${refusal.code}: ${refusal.detail}`, finishedAt: now })
        .where(and(eq(serverCommands.id, id), eq(serverCommands.state, 'approved')));
      return { ok: false, refusals: [refusal] };
    }
  }
  const handed = await claimHandOver(row, now);
  if (!handed.ok) return { ok: false, refusals: [handed.refusal] };
  const [claimed] = await db
    .update(serverCommands)
    .set({ state: 'running', claimedAt: now })
    .where(and(eq(serverCommands.id, id), eq(serverCommands.state, 'approved')))
    .returning();
  if (!claimed) {
    const again = await servedRow(projectId, id);
    return { ok: false, refusals: [notReadyRefusal(id, again?.state ?? 'gone')] };
  }
  await recordAgentHold(claimed, projectId, now);
  const [view] = await viewsOf([claimed]);
  if (!view) throw new Error('a claimed command has no view');
  // the order's params were typed by the door when it was ordered (`order-shapes.ts`), so the agent
  // receives them as stored (the value it signs); the withholder is for what is READ back, never for
  // what the agent must run
  const command = { ...view, params: claimed.params };
  return {
    ok: true,
    command,
    signature: signCommand(env.JWT_SECRET, signedOf(claimed)),
    machine: await machineStanding(claimed.serverName),
    ...(await handed.delivered(claimed.serverName)),
  };
}

function exitCodeOf(report: ServerCommandReport): number | null {
  if (report.exitCode !== undefined) return report.exitCode;
  const inAfter = report.after?.exitCode;
  return Number.isInteger(inAfter) ? (inAfter as number) : null;
}

/** The infra agent's result: the before and after it saw and what happened, under core's signature. */

export async function reportCommand(
  projectId: string,
  id: string,
  report: ServerCommandReport,
  now: Date = new Date(),
): Promise<ServerOutcome<{ command: ServerCommandView }>> {
  const row = await servedRow(projectId, id);
  if (!row) return { ok: false, refusals: [commandUnknownRefusal(id)] };
  const settled = row.state === 'succeeded' || row.state === 'failed';
  if (row.state !== 'running' && !settled) {
    return { ok: false, refusals: [notRunningRefusal(id, row.state)] };
  }
  if (!signatureMatches(signCommand(env.JWT_SECRET, signedOf(row)), report.signature)) {
    return { ok: false, refusals: [signatureMismatchRefusal(id)] };
  }
  if (row.state !== 'running') {
    const sameOutcome = row.state === (report.ok ? 'succeeded' : 'failed');
    if (!sameOutcome || row.result === LEASE_COMMAND_RESULT) {
      return { ok: false, refusals: [notRunningRefusal(id, row.state)] };
    }
    const [again] = await viewsOf([row]);
    if (!again) throw new Error('a reported command has no view');
    return { ok: true, command: again };
  }
  const held = await reportedOf(row, report);
  report = held.report;
  report = await cutHandedValues(row.projectId, row.action, row.params, report);
  // the machine already ran the action: what it reported is kept typed and within bound, never refused
  const kind = (await kindsOf([row.serverName])).get(row.serverName);
  const at = (field: string) => ({ kind, action: row.action, field });
  const kept = (given: Record<string, unknown> | null | undefined, field: string) =>
    given ? fittedObject(withheldObject(given, at(field)), at(field)) : null;
  const done = await db.transaction(async (tx) => {
    const [reported] = await tx
      .update(serverCommands)
      .set({
        state: report.ok ? 'succeeded' : 'failed',
        before: kept(report.before, 'before') ?? beforeUnread(row.action),
        after: kept(report.after, 'after'),
        result: held.toSecret
          ? report.result
          : (report.ok ? withheldText : withheldFailure)(report.result, at('result')),
        exitCode: exitCodeOf(report),
        finishedAt: now,
      })
      .where(and(eq(serverCommands.id, id), eq(serverCommands.state, 'running')))
      .returning();
    if (reported) await settleServiceRecord(tx, reported);
    return reported;
  });
  if (!done) {
    const again = await servedRow(projectId, id);
    return { ok: false, refusals: [notRunningRefusal(id, again?.state ?? 'gone')] };
  }
  await recordAgentHold(done, projectId, now);
  const [command] = await viewsOf([done]);
  if (!command) throw new Error('a reported command has no view');
  return { ok: true, command };
}
