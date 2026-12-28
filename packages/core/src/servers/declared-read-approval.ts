// A declared read off the exec door's read-only form runs only once its declaration, as written, is
// approved by the machine's approvers through the REQ-126 flow (master decision d5dcdef3).

import type {
  ServerDeclaredRead,
  ServerDeclaredReadApproval,
  ServerDeclaredReadApprovalResponse,
} from '@forge/contracts/servers';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import { type CommandActor, orderCommand } from './commands.js';
import { execPathOf } from './exec-argv.js';
import { resolveServer, type ServerOutcome } from './service.js';

type Row = typeof serverCommands.$inferSelect;

export const declaredParamsOf = (read: ServerDeclaredRead) => ({
  ...(read.target ? { target: read.target } : {}),
  command: read.command,
  ...(read.container ? { container: read.container } : {}),
});

export const needsApproval = (read: ServerDeclaredRead) => execPathOf(read.command) !== 'read';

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

/** The run that approved this declaration as written, or the request still waiting for it. */
export async function declarationApproval(
  projectId: string,
  read: ServerDeclaredRead,
): Promise<{ approval: ServerDeclaredReadApproval; row: Row | null }> {
  if (!needsApproval(read)) return { approval: 'none', row: null };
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
    detail: `${read.name}: its argv is not on the exec door's read-only form, so it runs only once ${who} approve this declaration as written; ${ask}. Once approved every run of it runs at once, and a change to it asks again. Nothing ran.`,
  };
}

/** Asks the machine's approvers to approve the declaration: one exec of it waiting for them, or the one already waiting. */
export async function askReadApproval(
  projectId: string,
  actor: CommandActor,
  read: ServerDeclaredRead,
): Promise<ServerOutcome<{ answer: ServerDeclaredReadApprovalResponse; created: boolean }>> {
  if (!needsApproval(read)) {
    const detail = `${read.name} is on the exec door's read-only form, so it runs at once and needs no approval; POST /api/projects/<id>/servers/reads/${read.name} runs it`;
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
    { readName: read.name },
  );
  if (!ordered.ok) return ordered;
  const { id, state } = ordered.command;
  return { ok: true, answer: { read: read.name, commandId: id, state, approvers }, created: true };
}
