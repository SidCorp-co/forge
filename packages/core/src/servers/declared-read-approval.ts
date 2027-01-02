// A declared read off the exec door's read-only form runs at once unless the project's tier policy
// holds that command for a person (ISS-2418 c1, master decision of 2027-01-01); where it holds it,
// the declaration, as written, is approved once by the machine's approvers (REQ-126).

import {
  type ServerCommandRequest,
  type ServerDeclaredRead,
  type ServerDeclaredReadApproval,
  type ServerDeclaredReadApprovalResponse,
  serverActionsOf,
} from '@forge/contracts/servers';
import { tierOfResource } from '@forge/contracts/tiers';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import { readTierFacts, tierDecisionFrom } from '../project-config/index.js';
import { orderReach } from './approval.js';
import { type CommandActor, orderCommand } from './commands.js';
import { argvRouted, execPathOf } from './exec-argv.js';
import { resolveServer, type ServerOutcome } from './service.js';

type Row = typeof serverCommands.$inferSelect;

export const declaredParamsOf = (read: ServerDeclaredRead) => ({
  ...(read.target ? { target: read.target } : {}),
  command: read.command,
  ...(read.container ? { container: read.container } : {}),
});

const offForm = (read: ServerDeclaredRead) => execPathOf(read.command) !== 'read';

/** Whether ordering this read's command would wait for a person under the project's tier policy. */
async function policyHolds(projectId: string, read: ServerDeclaredRead): Promise<boolean> {
  const found = await resolveServer(projectId, read.server, read.service);
  if (!found.ok) return true;
  const { server, service } = found;
  const facts = await readTierFacts(projectId);
  const resource = {
    kind: 'server' as const,
    name: server.name,
    serverEnvironment: server.environment,
  };
  const allows = facts.allows[tierOfResource(resource, facts).tier];
  const request: ServerCommandRequest = {
    server: read.server,
    action: 'exec',
    params: declaredParamsOf(read),
  };
  const entry = argvRouted(
    serverActionsOf(server.kind, server.environment, allows).find((a) => a.action === 'exec'),
    request,
    allows.read,
  );
  if (!entry) return true;
  const machine = tierDecisionFrom(facts, resource, entry.writes ? 'write' : 'read');
  const reached = orderReach(facts, machine, entry, service.environment, server.environment);
  return 'refusal' in reached || reached.entry.needsApproval;
}

/** A declaration waits for its approvers only off the read-only form and where the policy holds it. */
export const needsApproval = async (projectId: string, read: ServerDeclaredRead) =>
  offForm(read) && (await policyHolds(projectId, read));

const RAN = ['approved', 'running', 'succeeded', 'failed'] as const;

async function latest(
  projectId: string,
  read: ServerDeclaredRead,
  states: readonly Row['state'][],
) {
  const [row] = await db
    .select()
    .from(serverCommands)
    .where(
      and(
        eq(serverCommands.projectId, projectId),
        eq(serverCommands.action, 'exec'),
        eq(serverCommands.readName, read.name),
        eq(serverCommands.serverName, read.server),
        eq(serverCommands.serviceName, read.service),
        inArray(serverCommands.state, [...states]),
        sql`${serverCommands.params} = ${JSON.stringify(declaredParamsOf(read))}::jsonb`,
        states.includes('waiting_approval') ? undefined : isNotNull(serverCommands.approverId),
      ),
    )
    .orderBy(desc(serverCommands.createdAt))
    .limit(1);
  return row ?? null;
}

export async function declarationApproval(
  projectId: string,
  read: ServerDeclaredRead,
): Promise<{ approval: ServerDeclaredReadApproval; row: Row | null }> {
  if (!(await needsApproval(projectId, read))) return { approval: 'none', row: null };
  const approved = await latest(projectId, read, RAN);
  if (approved) return { approval: 'approved', row: approved };
  const waiting = await latest(projectId, read, ['waiting_approval']);
  return waiting ? { approval: 'waiting', row: waiting } : { approval: 'needed', row: null };
}

async function approversOf(projectId: string, read: ServerDeclaredRead): Promise<string[]> {
  const found = await resolveServer(projectId, read.server, read.service);
  return found.ok ? (found.server.approvers ?? []).map((a) => a.name) : [];
}

export async function notApprovedRefusal(
  projectId: string,
  read: ServerDeclaredRead,
  waiting: Row | null,
): Promise<Refusal> {
  const names = await approversOf(projectId, read);
  const who =
    names.length > 0
      ? `${read.server}'s approvers (${names.join(', ')})`
      : `an approver ${read.server} names, and it names none yet: a project admin names them with PATCH /api/projects/<id>/servers/${read.server} { approverIds }`;
  const ask = waiting
    ? `the request waits as command ${waiting.id}, approved at POST /api/projects/<id>/servers/commands/${waiting.id}/approve`
    : `ask once with POST /api/projects/<id>/servers/reads/${read.name}/approval`;
  return {
    code: 'SERVER_READ_NOT_APPROVED',
    path: '/name',
    detail: `${read.name}: its argv is off the exec door's read-only form and the project's tier policy holds that command for a person, so it runs only once ${who} approve this declaration as written; ${ask}. Once approved every run of it runs at once, and a change to it asks again. Nothing ran.`,
  };
}

export async function askReadApproval(
  projectId: string,
  actor: CommandActor,
  read: ServerDeclaredRead,
): Promise<ServerOutcome<{ answer: ServerDeclaredReadApprovalResponse; created: boolean }>> {
  if (!(await needsApproval(projectId, read))) {
    const why = offForm(read)
      ? "the project's tier policy holds no such command on that machine for a person"
      : "it is on the exec door's read-only form";
    const detail = `${read.name} runs at once and needs no approval, as ${why}; POST /api/projects/<id>/servers/reads/${read.name} runs it`;
    return {
      ok: false,
      refusals: [{ code: 'SERVER_READ_NEEDS_NO_APPROVAL', path: '/name', detail }],
    };
  }
  const held = await declarationApproval(projectId, read);
  const approvers = await approversOf(projectId, read);
  if (held.row) {
    const answer = { read: read.name, commandId: held.row.id, state: held.row.state, approvers };
    return { ok: true, answer, created: false };
  }
  const ordered = await orderCommand(
    projectId,
    actor,
    { server: read.server, service: read.service, action: 'exec', params: declaredParamsOf(read) },
    new Date(),
    { readName: read.name, ask: true },
  );
  if (!ordered.ok) return ordered;
  const { id, state } = ordered.command;
  return { ok: true, answer: { read: read.name, commandId: id, state, approvers }, created: true };
}
