// A project's declared app-level reads (REQ-152): each a fixed argv its document names for one of its
// own services, run by name as an exec the door reads as read-only, recorded on the service history
// with the read's name, and answered scrubbed. An argv that could write is refused when declared, and
// again before it runs, so this door never orders one that waits for an approval.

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
import { readProjectDocument } from '../project-config/index.js';
import { REPLY_WAIT_MS, repliedRow } from './command-wait.js';
import { type CommandActor, orderCommand } from './commands.js';
import { execPathOf } from './exec-argv.js';
import { orderParamsFault } from './order-shapes.js';
import { withheldFailure, withheldText } from './report-shapes.js';
import { resolveServer, type ServerOutcome } from './service.js';

const HOW_TO_DECLARE =
  'this project declares no read. A project admin adds one to the project document under `serviceReads` (PUT /api/projects/<id>/config): { name, server, service, summary: what it reads, command: the read-only argv, target?, container? }; an argv the exec door does not read as read-only is refused there';

const WRITES_WHY =
  'the exec door does not read this argv as read-only, and a declared read never waits for an approval; a command that writes is ordered as an exec, which waits for a person (REQ-126)';

type ReadFault = {
  code: 'SERVICE_READ_WRITES' | 'SERVICE_READ_REFUSED';
  path: string;
  detail: string;
};

const paramsOf = (read: ServerDeclaredRead) => ({
  ...(read.target ? { target: read.target } : {}),
  command: read.command,
  ...(read.container ? { container: read.container } : {}),
});

async function declaredOf(projectId: string): Promise<ServerDeclaredRead[]> {
  return (await readProjectDocument(projectId))?.document.serviceReads ?? [];
}

/** Why each declared read cannot stand, checked when the project document is written. */
export async function serviceReadFaults(
  projectId: string,
  document: { serviceReads?: readonly ServerDeclaredRead[] | undefined },
): Promise<ReadFault[]> {
  const out: ReadFault[] = [];
  for (const [i, read] of (document.serviceReads ?? []).entries()) {
    const at = `/serviceReads/${i}`;
    if (execPathOf(read.command) !== 'read') {
      out.push({
        code: 'SERVICE_READ_WRITES',
        path: `${at}/command`,
        detail: `read ${read.name}: ${WRITES_WHY}. Nothing was saved.`,
      });
      continue;
    }
    const found = await resolveServer(projectId, read.server, read.service);
    const fault = found.ok
      ? orderParamsFault(found.server.kind, 'exec', paramsOf(read), 'command')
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

/** The reads a project declares: name, service and what it reads, never the argv. */
export async function listDeclaredReads(
  projectId: string,
): Promise<ServerDeclaredReadListResponse> {
  const reads: ServerDeclaredReadView[] = (await declaredOf(projectId)).map((r) => ({
    name: r.name,
    server: r.server,
    service: r.service,
    summary: r.summary,
  }));
  return { reads, howToDeclare: reads.length === 0 ? HOW_TO_DECLARE : null };
}

const CUT_MARK = /^\[cut: [^\]\n]*\]/;

/** Run the declared read `name` on its service and answer with what it printed, scrubbed. */
export async function runServiceRead(
  projectId: string,
  actor: CommandActor,
  name: string,
  waitMs: number = REPLY_WAIT_MS,
): Promise<ServerOutcome<{ answer: ServerDeclaredReadRunResponse }>> {
  const declared = await declaredOf(projectId);
  const read = declared.find((r) => r.name === name);
  if (!read) {
    const names = declared.map((r) => r.name).join(', ') || 'none';
    return {
      ok: false,
      refusals: [
        {
          code: 'SERVER_READ_UNDECLARED',
          path: '/name',
          detail: `this project declares no read named ${name}; it declares ${names} (GET /api/projects/<id>/servers/reads lists them). Nothing ran.`,
        },
      ],
    };
  }
  if (execPathOf(read.command) !== 'read') {
    return {
      ok: false,
      refusals: [
        {
          code: 'SERVER_READ_WRITES',
          path: '/name',
          detail: `${name}: ${WRITES_WHY}. Nothing ran.`,
        },
      ],
    };
  }
  const ordered = await orderCommand(
    projectId,
    actor,
    { server: read.server, service: read.service, action: 'exec', params: paramsOf(read) },
    new Date(),
    { readName: name },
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
