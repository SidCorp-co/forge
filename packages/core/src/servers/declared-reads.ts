// REQ-152: a declared read runs by name; one the tier policy holds runs only once its declaration is
// approved (`declared-read-approval.ts`).

import {
  SERVER_DECLARED_READ_LIMITS,
  type ServerDeclaredRead,
  type ServerDeclaredReadListResponse,
  type ServerDeclaredReadRunResponse,
  type ServerDeclaredReadView,
} from '@forge/contracts/servers';
import { scrubLogText } from '@forge/observability';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import { readProjectDocument } from '../project-config/index.js';
import { REPLY_WAIT_MS, repliedRow } from './command-wait.js';
import { type CommandActor, orderCommand } from './commands.js';
import {
  askReadApproval,
  declarationApproval,
  declaredParamsOf,
  notApprovedRefusal,
} from './declared-read-approval.js';
import { orderParamsFault } from './order-shapes.js';
import { withheldFailure, withheldText } from './report-shapes.js';
import { resolveServer, type ServerOutcome } from './service.js';

const HOW_TO_DECLARE =
  "this project declares no read. A project admin adds one to the project document under `serviceReads` (PUT /api/projects/<id>/config): { name, server, service, summary: what it reads, command: the argv, target?, container? }; an argv off the exec door's read-only form that the project's tier policy holds for a person runs only once the machine's approvers approve the declaration";

type ReadFault = { code: 'SERVICE_READ_REFUSED'; path: string; detail: string };

async function declaredOf(projectId: string): Promise<ServerDeclaredRead[]> {
  return (await readProjectDocument(projectId))?.document.serviceReads ?? [];
}

export async function serviceReadFaults(
  projectId: string,
  document: { serviceReads?: readonly ServerDeclaredRead[] | undefined },
): Promise<ReadFault[]> {
  const out: ReadFault[] = [];
  for (const [i, read] of (document.serviceReads ?? []).entries()) {
    const at = `/serviceReads/${i}`;
    const found = await resolveServer(projectId, read.server, read.service);
    const fault = found.ok
      ? orderParamsFault(found.server.kind, 'exec', declaredParamsOf(read), 'command')
      : found.refusals[0];
    if (fault) {
      out.push({
        code: 'SERVICE_READ_REFUSED',
        path: found.ok ? at : `${at}/service`,
        detail: `read ${read.name}: ${fault.code}: ${fault.detail}`,
      });
    }
  }
  return out;
}

export async function listDeclaredReads(
  projectId: string,
): Promise<ServerDeclaredReadListResponse> {
  const reads: ServerDeclaredReadView[] = [];
  for (const r of await declaredOf(projectId)) {
    const { approval } = await declarationApproval(projectId, r);
    reads.push({
      name: r.name,
      server: r.server,
      service: r.service,
      summary: r.summary,
      approval,
    });
  }
  return { reads, howToDeclare: reads.length === 0 ? HOW_TO_DECLARE : null };
}

const CUT_MARK = /^\[cut: [^\]\n]*\]/;

async function declaredNamed(
  projectId: string,
  name: string,
): Promise<ServerDeclaredRead | { refusal: Refusal }> {
  const declared = await declaredOf(projectId);
  const read = declared.find((r) => r.name === name);
  if (read) return read;
  const names = declared.map((r) => r.name).join(', ') || 'none';
  return {
    refusal: {
      code: 'SERVER_READ_UNDECLARED',
      path: '/name',
      detail: `this project declares no read named ${name}; it declares ${names} (GET /api/projects/<id>/servers/reads lists them). Nothing ran.`,
    },
  };
}

export async function requestReadApproval(projectId: string, actor: CommandActor, name: string) {
  const read = await declaredNamed(projectId, name);
  return 'refusal' in read
    ? { ok: false as const, refusals: [read.refusal] }
    : askReadApproval(projectId, actor, read);
}

export async function runServiceRead(
  projectId: string,
  actor: CommandActor,
  name: string,
  waitMs: number = REPLY_WAIT_MS,
): Promise<ServerOutcome<{ answer: ServerDeclaredReadRunResponse }>> {
  const read = await declaredNamed(projectId, name);
  if ('refusal' in read) return { ok: false, refusals: [read.refusal] };
  const held = await declarationApproval(projectId, read);
  if (held.approval === 'needed' || held.approval === 'waiting') {
    return { ok: false, refusals: [await notApprovedRefusal(projectId, read, held.row)] };
  }
  const ordered = await orderCommand(
    projectId,
    actor,
    { server: read.server, service: read.service, action: 'exec', params: declaredParamsOf(read) },
    new Date(),
    { readName: name, ...(held.row ? { approvedIn: held.row } : {}) },
  );
  if (!ordered.ok) return ordered;
  const [queued] = await db
    .select()
    .from(serverCommands)
    .where(eq(serverCommands.id, ordered.command.id));
  if (!queued) throw new Error('an ordered declared read has no row');
  const row = await repliedRow(queued, waitMs);
  const at = { action: 'exec', field: 'result', as: 'log' as const };
  const shown =
    row.result === null
      ? null
      : scrubLogText((row.state === 'failed' ? withheldFailure : withheldText)(row.result, at));
  return {
    ok: true,
    answer: {
      read: name,
      commandId: row.id,
      server: row.serverName,
      service: row.serviceName ?? read.service,
      state: row.state,
      exitCode: row.exitCode,
      output: shown,
      outputLimit: SERVER_DECLARED_READ_LIMITS.outputChars,
      cut: shown === null ? null : (CUT_MARK.exec(shown)?.[0] ?? null),
      finishedAt: row.finishedAt?.toISOString() ?? null,
    },
  };
}
