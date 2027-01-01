// The lines the machine's agent runs inside a recorded session (ISS-1847, REQ-126 BC-15, BC-8): a
// kubectl argv on a k8s machine or a docker exec on a coolify or docker one. A holder of the session
// orders a line; the agent lists the pending ones, claims one under core's signature, runs it under
// its own guards (the declared services, the pods a workload owns, the owner-approval acts) and
// reports what it printed. The line and its output are stored as the session's own entries, scrubbed
// before storage; the raw order is kept only until its run ends. A revoke that cuts the session
// cancels its lines, so a line claimed after the cut is refused by name.

import {
  SERVER_SESSION_LINE_KIND_OF,
  type ServerCommandView,
  type ServerKind,
  type ServerSessionLineClaimResponse,
  type ServerSessionLineKind,
  type ServerSessionLineOrder,
  type ServerSessionLineReport,
  type ServerSessionLineState,
  type ServerSessionLineView,
} from '@forge/contracts/servers';
import { and, asc, eq, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverSessionLines, serverSessions, servers } from '../db/schema-servers.js';
import { env } from '../lib/env.js';
import type { Refusal } from '../lib/refusal.js';
import { type CommandActor, orderCommand } from './commands.js';
import { execArgvFault, execPathOf } from './exec-argv.js';
import { machineStanding } from './machine-standing.js';
import { claimCutoff } from './rules.js';
import type { ServerOutcome } from './service.js';
import { appendEntries, maskedByOrderRules, sessionStanding, storedText } from './sessions.js';
import { signatureMatches, signCommand } from './signature.js';

type Row = typeof serverSessionLines.$inferSelect;

const refusal = (code: Refusal['code'], path: string, detail: string): Refusal => ({
  code,
  path,
  detail,
});

const unknownRefusal = (id: string) =>
  refusal(
    'SERVER_SESSION_LINE_UNKNOWN',
    '/line',
    `this project has no session line ${id}; GET /api/projects/<id>/servers/session-lines lists them`,
  );

const argvOf = (line: ServerSessionLineOrder['line']): string[] =>
  line.kind === 'exec'
    ? line.command
    : line.argv[0] === 'kubectl'
      ? line.argv
      : ['kubectl', ...line.argv];

const kubectlWriteRefusal = refusal(
  'SERVER_SESSION_LINE_WRITES',
  '/line/argv',
  'this kubectl line can write, and a session runs only a read-only line at once; order the typed command that does it (restart, scale, set_env, set_command, deploy, delete, exec) at POST /api/projects/<id>/servers/commands, which runs under the project’s tier policy and is recorded',
);

/** What the history shows of a line: the words as typed, scrubbed. */
function textOf(line: ServerSessionLineOrder['line']): string {
  const words =
    line.kind === 'kubectl'
      ? ['kubectl', ...line.argv]
      : ['exec', `${line.target}${line.index ? `#${line.index}` : ''}`, '--', ...line.command];
  return storedText(words.join(' '));
}

const viewOf = (row: Row): ServerSessionLineView => ({
  id: row.id,
  sessionId: row.sessionId,
  server: row.serverName,
  environment: row.environment,
  kind: row.kind,
  state: row.state,
  text: maskedByOrderRules(row.text),
  mode: row.mode,
  createdAt: row.createdAt.toISOString(),
  finishedAt: row.finishedAt?.toISOString() ?? null,
});

/** The signed part of a line: the raw order is in the params, so a claim is for exactly that order. */
const signedOf = (row: Row) => ({
  id: row.id,
  projectId: row.projectId,
  serverName: row.serverName,
  environment: row.environment,
  action: `session_${row.kind}`,
  params: { sessionId: row.sessionId, mode: row.mode, line: row.line ?? null },
});

/** A line the agent claimed and never reported is closed failed, as a command is (CLAIM_LEASE_MS). */
async function reapStaleLines(projectId: string, now: Date): Promise<void> {
  await db
    .update(serverSessionLines)
    .set({ state: 'failed', line: null, finishedAt: now })
    .where(
      and(
        eq(serverSessionLines.projectId, projectId),
        eq(serverSessionLines.state, 'running'),
        lt(serverSessionLines.claimedAt, claimCutoff(now)),
      ),
    );
}

/** A holder of an open session orders one line for its machine's agent. */
export async function orderLine(
  projectId: string,
  actor: CommandActor,
  order: ServerSessionLineOrder,
  now: Date = new Date(),
): Promise<ServerOutcome<{ line: ServerSessionLineView } | { command: ServerCommandView }>> {
  const [session] = await db
    .select()
    .from(serverSessions)
    .where(and(eq(serverSessions.projectId, projectId), eq(serverSessions.id, order.sessionId)));
  if (!session) {
    return {
      ok: false,
      refusals: [
        refusal(
          'SERVER_SESSION_UNKNOWN',
          '/sessionId',
          `this project has no session ${order.sessionId}; GET /api/projects/<id>/servers/sessions lists them`,
        ),
      ],
    };
  }
  if (session.actorId !== actor.id && session.openedBy !== actor.id) {
    return {
      ok: false,
      refusals: [
        refusal(
          'SERVER_SESSION_LINE_NOT_YOURS',
          '/sessionId',
          `session ${session.id} belongs to its grantee and to whoever opened it; a line is ordered only by one of them`,
        ),
      ],
    };
  }
  const [machine] = session.serverId
    ? await db.select({ kind: servers.kind }).from(servers).where(eq(servers.id, session.serverId))
    : [];
  const takes = machine ? SERVER_SESSION_LINE_KIND_OF[machine.kind as ServerKind] : null;
  if (!takes || takes !== order.line.kind) {
    return {
      ok: false,
      refusals: [
        refusal(
          'SERVER_SESSION_LINE_KIND',
          '/line/kind',
          takes
            ? `machine ${session.serverName} is ${machine?.kind}; its session takes a ${takes} line, not ${order.line.kind}`
            : `machine ${session.serverName} ${machine ? `is ${machine.kind}, whose shell is a person's own ssh certificate` : 'is no longer declared'}; the agent runs no session line there`,
        ),
      ],
    };
  }
  const words = argvOf(order.line);
  const leak = execArgvFault(
    `session ${order.line.kind} line`,
    order.line.kind === 'kubectl' ? '/line/argv' : '/line/command',
    words,
  );
  if (leak) return { ok: false, refusals: [leak] };
  const writes = execPathOf(words) === 'write';
  if (writes && order.line.kind === 'kubectl')
    return { ok: false, refusals: [kubectlWriteRefusal] };
  // the session must still stand: appending the line's own entry cuts a session whose grant ended
  const recorded = await appendEntries(
    projectId,
    session.id,
    { entries: [{ kind: 'command', text: textOf(order.line) }] },
    now,
  );
  if (!recorded.ok) return recorded;
  if (writes && order.line.kind === 'exec') {
    const { service, target, command, index } = order.line;
    return orderCommand(
      projectId,
      actor,
      {
        server: session.serverName,
        ...(service === undefined ? {} : { service }),
        action: 'exec',
        params: {
          target,
          command,
          ...(index === undefined || machine?.kind === 'docker' ? {} : { index }),
        },
      },
      now,
    );
  }
  const [row] = await db
    .insert(serverSessionLines)
    .values({
      sessionId: session.id,
      projectId,
      serverName: session.serverName,
      environment: session.environment,
      kind: order.line.kind as ServerSessionLineKind,
      line: order.line,
      text: textOf(order.line),
      mode: session.level === 'root' ? 'approved' : 'immediate',
      orderedBy: actor.id,
      createdAt: now,
    })
    .returning();
  if (!row) throw new Error('a session line insert returned no row');
  return { ok: true, line: viewOf(row) };
}

/** The project's lines, oldest first so the agent runs them in the order they were typed. */
export async function linesOfProject(
  projectId: string,
  filter: { state?: ServerSessionLineState | undefined; session?: string | undefined } = {},
  now: Date = new Date(),
): Promise<ServerSessionLineView[]> {
  await reapStaleLines(projectId, now);
  const rows = await db
    .select()
    .from(serverSessionLines)
    .where(
      and(
        eq(serverSessionLines.projectId, projectId),
        filter.state ? eq(serverSessionLines.state, filter.state) : undefined,
        filter.session ? eq(serverSessionLines.sessionId, filter.session) : undefined,
      ),
    )
    .orderBy(asc(serverSessionLines.createdAt), asc(serverSessionLines.id))
    .limit(100);
  return rows.map(viewOf);
}

async function rowOf(projectId: string, id: string): Promise<Row | null> {
  const [row] = await db
    .select()
    .from(serverSessionLines)
    .where(and(eq(serverSessionLines.projectId, projectId), eq(serverSessionLines.id, id)));
  return row ?? null;
}

/** The agent takes a pending line to run, once, if its session and grant still stand. */
export async function claimLine(
  projectId: string,
  id: string,
  now: Date = new Date(),
): Promise<ServerOutcome<ServerSessionLineClaimResponse>> {
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [unknownRefusal(id)] };
  if (row.state !== 'pending') {
    return {
      ok: false,
      refusals: [
        refusal(
          'SERVER_SESSION_LINE_NOT_PENDING',
          '/line',
          `session line ${id} is ${row.state}, not pending; only a pending line is claimed, once`,
        ),
      ],
    };
  }
  // a revoke between the order and the claim: the session is cut here (which cancels its lines) and the line refused
  const standing = await sessionStanding(projectId, row.sessionId, now);
  if (standing?.state !== 'open') {
    return {
      ok: false,
      refusals: [
        refusal(
          'SERVER_SESSION_NOT_OPEN',
          '/session',
          `session ${row.sessionId} is ${standing?.state ?? 'gone'}${standing?.endReason ? ` (${standing.endReason})` : ''}; its line is cancelled and not run`,
        ),
      ],
    };
  }
  const [claimed] = await db
    .update(serverSessionLines)
    .set({ state: 'running', claimedAt: now })
    .where(and(eq(serverSessionLines.id, id), eq(serverSessionLines.state, 'pending')))
    .returning();
  if (!claimed?.line) {
    const again = await rowOf(projectId, id);
    return {
      ok: false,
      refusals: [
        refusal(
          'SERVER_SESSION_LINE_NOT_PENDING',
          '/line',
          `session line ${id} is ${again?.state ?? 'gone'}, not pending`,
        ),
      ],
    };
  }
  return {
    ok: true,
    line: viewOf(claimed),
    order: claimed.line as ServerSessionLineOrder['line'],
    signature: signCommand(env.JWT_SECRET, signedOf(claimed)),
    machine: await machineStanding(claimed.serverName),
  };
}

/** The agent's output for a claimed line: stored as the session's own output entry, scrubbed. */
export async function reportLine(
  projectId: string,
  id: string,
  report: ServerSessionLineReport,
  now: Date = new Date(),
): Promise<ServerOutcome<{ line: ServerSessionLineView }>> {
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [unknownRefusal(id)] };
  if (row.state !== 'running') {
    return {
      ok: false,
      refusals: [
        refusal(
          'SERVER_SESSION_LINE_NOT_RUNNING',
          '/line',
          `session line ${id} is ${row.state}, not running; a report is taken once, for a line this agent claimed and the session has not cut`,
        ),
      ],
    };
  }
  if (!signatureMatches(signCommand(env.JWT_SECRET, signedOf(row)), report.signature)) {
    return {
      ok: false,
      refusals: [
        refusal(
          'SERVER_SESSION_LINE_SIGNATURE_MISMATCH',
          '/signature',
          `the signature does not match session line ${id}; report with the one its claim returned`,
        ),
      ],
    };
  }
  const recorded = await appendEntries(
    projectId,
    row.sessionId,
    { entries: [{ kind: 'output', text: report.result }] },
    now,
  );
  if (!recorded.ok) return recorded;
  const [done] = await db
    .update(serverSessionLines)
    .set({ state: report.ok ? 'done' : 'failed', line: null, finishedAt: now })
    .where(and(eq(serverSessionLines.id, id), eq(serverSessionLines.state, 'running')))
    .returning();
  if (!done) {
    const again = await rowOf(projectId, id);
    return {
      ok: false,
      refusals: [
        refusal(
          'SERVER_SESSION_LINE_NOT_RUNNING',
          '/line',
          `session line ${id} is ${again?.state ?? 'gone'}, not running`,
        ),
      ],
    };
  }
  return { ok: true, line: viewOf(done) };
}
