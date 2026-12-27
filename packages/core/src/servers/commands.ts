// The history ledger and the approval gate of infrastructure commands (ISS-1847, REQ-126 BC-4..7,
// BC-15, BC-25): a command is ordered, routed (at once, waiting for the approval permission holder,
// or under an Auto grant), claimed once by the infra agent under core's signature, and reported
// with what it saw before and after. Each command is one row, written in the order it happens.

import {
  SERVER_APPROVAL_ACTIONS,
  SERVER_COMMAND_LIMITS,
  type ServerCommandClaimResponse,
  type ServerCommandReport,
  type ServerCommandRequest,
  type ServerCommandState,
  type ServerCommandView,
  serverActionsOf,
} from '@forge/contracts/servers';
import { tierOfResource } from '@forge/contracts/tiers';
import { and, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { serverAutoGrants, serverCommands, servers } from '../db/schema-servers.js';
import { env } from '../lib/env.js';
import type { Refusal } from '../lib/refusal.js';
import { readTierFacts, tierActRefusal, tierDecisionFrom } from '../project-config/index.js';
import { rowOf as accessRowOf } from './access-rows.js';
import { approverFault } from './approvers.js';
import { brokerGrantRefusal } from './broker-relay.js';
import { cursorFor, cursorOf } from './command-cursor.js';
import { dataReadFault } from './data-read-shape.js';
import { grantFor } from './grant-cover.js';
import { machineStanding } from './machine-standing.js';
import { maskedByOrderRules, maskedObject } from './masking.js';
import { orderParamsFault } from './order-shapes.js';
import { withheldFailure, withheldObject, withheldText } from './report-shapes.js';
import {
  claimCutoff,
  commandUnknownRefusal,
  deployVersionRefusal,
  grantEndedRefusal,
  grantStateOf,
  LEASE_COMMAND_RESULT,
  noInfraAgentFault,
  notReadyRefusal,
  notRunningRefusal,
  notWaitingRefusal,
  routeOf,
  selfApprovalRefusal,
  signatureMismatchRefusal,
  textSecretFault,
  UNCLAIMED_COMMAND_RESULT,
  unclaimedCutoff,
  unsupportedActionRefusal,
} from './rules.js';
import { resolveServer, type ServerOutcome } from './service.js';
import { type SignedCommand, signatureMatches, signCommand } from './signature.js';

export type CommandActor = { id: string; agency: 'human' | 'agent' };

type Row = typeof serverCommands.$inferSelect;

async function namesOf(ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({ id: users.id, name: users.displayName, email: users.email })
    .from(users)
    .where(inArray(users.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name ?? r.email ?? r.id]));
}

/** The kind of each named machine, for the placeholder a withheld value is replaced by. */
async function kindsOf(names: string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(names)];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({ name: servers.name, kind: servers.kind })
    .from(servers)
    .where(inArray(servers.name, wanted));
  return new Map(rows.map((r) => [r.name, r.kind]));
}

function viewOf(
  row: Row,
  names: Map<string, string>,
  kinds: Map<string, string> = new Map(),
): ServerCommandView {
  const at = (field: string) => ({ kind: kinds.get(row.serverName), action: row.action, field });
  return {
    id: row.id,
    projectId: row.projectId,
    server: row.serverName,
    service: row.serviceName,
    environment: row.environment,
    serviceEnvironment: row.serviceEnvironment ?? 'unknown',
    action: row.action,
    params: maskedObject(row.params, at('params')),
    state: row.state,
    mode: row.mode,
    actor: {
      id: row.actorId,
      name: row.actorId ? (names.get(row.actorId) ?? null) : null,
      agency: row.actorAgency,
    },
    approver: row.approverId
      ? { id: row.approverId, name: names.get(row.approverId) ?? row.approverId }
      : null,
    decisionNote:
      row.decisionNote === null ? null : maskedByOrderRules(row.decisionNote, at('note')),
    grantId: row.grantId,
    before: row.before === null ? null : withheldObject(row.before, at('before')),
    after: row.after === null ? null : withheldObject(row.after, at('after')),
    result:
      row.result === null
        ? null
        : (row.state === 'failed' ? withheldFailure : withheldText)(row.result, at('result')),
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

async function viewsOf(rows: Row[]): Promise<ServerCommandView[]> {
  const names = await namesOf(rows.flatMap((r) => [r.actorId, r.approverId]));
  const kinds = await kindsOf(rows.map((r) => r.serverName));
  return rows.map((r) => viewOf(r, names, kinds));
}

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
 * machine's history; any other project reads only its own.
 */
export async function commandsOfProject(
  projectId: string,
  filter: {
    server?: string | undefined;
    state?: ServerCommandState | undefined;
    limit?: number | undefined;
    before?: string | undefined;
    /** The infra agent's pass: it claims under its own project, so it is served that project's alone. */
    ownOnly?: boolean;
  } = {},
  now: Date = new Date(),
): Promise<{ commands: ServerCommandView[]; nextCursor: string | null }> {
  await reapStaleCommands(projectId, now);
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
          filter.ownOnly
            ? undefined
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
  return {
    commands: await viewsOf(page.map((f) => f.row)),
    nextCursor: found.length > limit && last ? cursorFor(last.stamp, last.row.id) : null,
  };
}

/** A row's time to the microsecond as the database holds it: a JS Date keeps milliseconds, and a cursor cut there would skip the rows sharing one. */
const STAMP_US = sql`to_char(${serverCommands.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
/**
 * A command the agent claimed and never reported stands `running` for good unless someone closes it
 * (a lease, ISS-1847's open debt). Reading a project's commands closes the lapsed ones failed,
 * naming why; the agent lists every pass, so no separate sweeper is needed.
 */
export async function reapStaleCommands(
  projectId: string,
  now: Date = new Date(),
): Promise<number> {
  const reaped = await db
    .update(serverCommands)
    .set({ state: 'failed', result: LEASE_COMMAND_RESULT, finishedAt: now })
    .where(
      and(
        eq(serverCommands.projectId, projectId),
        eq(serverCommands.state, 'running'),
        lt(serverCommands.claimedAt, claimCutoff(now)),
      ),
    )
    .returning({ id: serverCommands.id });
  const unclaimed = await db
    .update(serverCommands)
    .set({ state: 'failed', result: UNCLAIMED_COMMAND_RESULT, finishedAt: now })
    .where(
      and(
        eq(serverCommands.projectId, projectId),
        eq(serverCommands.state, 'approved'),
        lt(serverCommands.decidedAt, unclaimedCutoff(now)),
      ),
    )
    .returning({ id: serverCommands.id });
  return reaped.length + unclaimed.length;
}

async function rowOf(projectId: string, id: string): Promise<Row | null> {
  const [row] = await db
    .select()
    .from(serverCommands)
    .where(and(eq(serverCommands.projectId, projectId), eq(serverCommands.id, id)));
  return row ?? null;
}

/** An order's params by the allowlist of its (kind, action); a reported before or after is host output and reads structure only. */
function paramsSizeFault(params: Record<string, unknown>, label: string): Refusal | null {
  if (JSON.stringify(params).length > SERVER_COMMAND_LIMITS.paramsBytes) {
    return {
      code: 'SERVER_COMMAND_PARAM_SHAPE',
      path: `/${label}`,
      detail: `${label} is over ${SERVER_COMMAND_LIMITS.paramsBytes} characters; a command carries the names and values to change, not a payload`,
    };
  }
  return null;
}

/** Order a command: resolved against the project's machines, routed, and written as one ledger row. */
export async function orderCommand(
  projectId: string,
  actor: CommandActor,
  request: ServerCommandRequest,
  now: Date = new Date(),
): Promise<ServerOutcome<{ command: ServerCommandView }>> {
  const found = await resolveServer(projectId, request.server, request.service);
  if (!found.ok) return found;
  const { server, service } = found;
  const facts = await readTierFacts(projectId);
  const tier = tierOfResource(
    { kind: 'server', name: server.name, serverEnvironment: server.environment },
    facts,
  ).tier;
  const offered = serverActionsOf(server.kind, server.environment, facts.allows[tier]);
  const entry = offered.find((a) => a.action === request.action);
  if (!entry) {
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
    entry.writes ? 'write' : 'read',
  );
  if (decision.reach === 'refuse') {
    return { ok: false, refusals: [tierActRefusal(decision, 'a holder of servers.approve')] };
  }
  const isApprovalAct = (SERVER_APPROVAL_ACTIONS as readonly string[]).includes(request.action);
  const params = request.params ?? {};
  const versionFault = deployVersionRefusal(server.kind, request.action, params);
  if (versionFault) return { ok: false, refusals: [versionFault] };
  const fault =
    noInfraAgentFault(server, now) ??
    paramsSizeFault(params, 'params') ??
    dataReadFault(request.action, params) ??
    orderParamsFault(server.kind, request.action, params);
  if (fault) return { ok: false, refusals: [fault] };
  // an approval act (exec, delete_pod, scale, delete) is never Auto: no grant is looked for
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
  const route = routeOf(entry, grant !== null);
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
      params,
      state: route.state,
      mode: route.mode ?? 'approved',
      actorId: actor.id,
      actorAgency: actor.agency,
      grantId: grant?.id ?? null,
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
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [commandUnknownRefusal(id)] };
  if (row.state !== 'approved') return { ok: false, refusals: [notReadyRefusal(id, row.state)] };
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
  const [claimed] = await db
    .update(serverCommands)
    .set({ state: 'running', claimedAt: now })
    .where(and(eq(serverCommands.id, id), eq(serverCommands.state, 'approved')))
    .returning();
  if (!claimed) {
    const again = await rowOf(projectId, id);
    return { ok: false, refusals: [notReadyRefusal(id, again?.state ?? 'gone')] };
  }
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
  };
}

/** The infra agent's result: the before and after it saw and what happened, under core's signature. */
export async function reportCommand(
  projectId: string,
  id: string,
  report: ServerCommandReport,
  now: Date = new Date(),
): Promise<ServerOutcome<{ command: ServerCommandView }>> {
  const row = await rowOf(projectId, id);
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
  for (const label of ['before', 'after'] as const) {
    const given = report[label];
    const fault = given ? paramsSizeFault(given, label) : null;
    if (fault) return { ok: false, refusals: [fault] };
  }
  // the machine already ran the action: what it reported is kept in typed shapes only, never refused
  const kind = (await kindsOf([row.serverName])).get(row.serverName);
  const at = (field: string) => ({ kind, action: row.action, field });
  const [done] = await db
    .update(serverCommands)
    .set({
      state: report.ok ? 'succeeded' : 'failed',
      before: report.before ? withheldObject(report.before, at('before')) : null,
      after: report.after ? withheldObject(report.after, at('after')) : null,
      result: (report.ok ? withheldText : withheldFailure)(report.result, at('result')),
      finishedAt: now,
    })
    .where(and(eq(serverCommands.id, id), eq(serverCommands.state, 'running')))
    .returning();
  if (!done) {
    const again = await rowOf(projectId, id);
    return { ok: false, refusals: [notRunningRefusal(id, again?.state ?? 'gone')] };
  }
  const [command] = await viewsOf([done]);
  if (!command) throw new Error('a reported command has no view');
  return { ok: true, command };
}
