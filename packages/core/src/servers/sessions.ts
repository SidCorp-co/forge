// Recorded shell sessions (ISS-1847, REQ-126 BC-15, BC-8): a session opens under an active
// `ssh_cert` or `root_session` access grant, the machine's agent appends what was typed and what came
// back, and every entry is scrubbed of secrets BEFORE it is stored, so the history page can show
// commands and output without holding a credential. A revoke of the grant cuts the open sessions at
// once, and an entry sent after the cut is refused by name so the agent ends the session on the host.

import {
  SERVER_SESSION_LIMITS,
  type ServerSessionAppend,
  type ServerSessionDetailResponse,
  type ServerSessionState,
  type ServerSessionView,
} from '@forge/contracts/servers';
import { scrubLogText } from '@forge/observability';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import {
  serverAccessGrants,
  serverCommands,
  serverSessionEntries,
  serverSessionLines,
  serverSessions,
} from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import type { CommandActor } from './commands.js';
import { secretValueIn } from './rules.js';
import type { ServerOutcome } from './service.js';

type Row = typeof serverSessions.$inferSelect;
type Grant = typeof serverAccessGrants.$inferSelect;

const refusal = (code: Refusal['code'], path: string, detail: string): Refusal => ({
  code,
  path,
  detail,
});

const unknownRefusal = (id: string) =>
  refusal(
    'SERVER_SESSION_UNKNOWN',
    '/session',
    `this project has no session ${id}; GET /api/projects/<id>/servers/sessions lists them`,
  );

const grantNotActiveRefusal = (id: string, why: string) =>
  refusal(
    'SERVER_SESSION_GRANT_NOT_ACTIVE',
    '/grantId',
    `access grant ${id} ${why}; a session opens under an active, unrevoked ssh_cert or root_session grant of this project`,
  );

const notOpenRefusal = (id: string, state: string, reason: string | null) =>
  refusal(
    'SERVER_SESSION_NOT_OPEN',
    '/session',
    `session ${id} is ${state}${reason ? ` (${reason})` : ''}; nothing more is recorded and the agent ends it on the host`,
  );

/** Whether the grant still lets a session run: not revoked, and inside its hour or its standing days. */
export function grantStands(
  grant: Pick<Grant, 'revokedAt' | 'expiresAt' | 'standingUntil' | 'standingId'>,
  now: Date,
): boolean {
  if (grant.revokedAt) return false;
  if (grant.standingId && grant.standingUntil) {
    return grant.standingUntil.getTime() > now.getTime();
  }
  return grant.expiresAt.getTime() > now.getTime();
}

async function viewsOf(rows: Row[]): Promise<ServerSessionView[]> {
  const ids = [...new Set(rows.map((r) => r.actorId).filter((x): x is string => x !== null))];
  const named = ids.length
    ? await db
        .select({ id: users.id, name: users.displayName, email: users.email })
        .from(users)
        .where(inArray(users.id, ids))
    : [];
  const names = new Map(named.map((u) => [u.id, u.name ?? u.email ?? u.id]));
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    server: r.serverName,
    environment: r.environment,
    grantId: r.grantId,
    level: r.level,
    actor: {
      id: r.actorId ?? '',
      name: r.actorId ? (names.get(r.actorId) ?? r.actorId) : 'removed user',
    },
    state: r.state,
    entryCount: r.entryCount,
    startedAt: r.startedAt.toISOString(),
    endedAt: r.endedAt?.toISOString() ?? null,
    endReason: r.endReason,
  }));
}

async function one(row: Row): Promise<ServerSessionView> {
  const [view] = await viewsOf([row]);
  if (!view) throw new Error('a session has no view');
  return view;
}

async function rowOf(projectId: string, id: string): Promise<Row | null> {
  const [row] = await db
    .select()
    .from(serverSessions)
    .where(and(eq(serverSessions.projectId, projectId), eq(serverSessions.id, id)));
  return row ?? null;
}

/** The one history row a session leaves when it ends, on the machine's history page. */
async function ledger(row: Row, grant: Grant | null, ok: boolean, result: string, now: Date) {
  await db.insert(serverCommands).values({
    projectId: row.projectId,
    serverId: row.serverId,
    serverName: row.serverName,
    environment: row.environment,
    action: 'session',
    params: {
      sessionId: row.id,
      grantId: row.grantId,
      level: row.level,
      entries: row.entryCount,
      startedAt: row.startedAt.toISOString(),
    },
    state: ok ? 'succeeded' : 'failed',
    mode: 'approved',
    actorId: row.actorId,
    actorAgency: grant?.granteeAgency ?? null,
    approverId: grant?.approverId ?? null,
    result,
    decidedAt: row.startedAt,
    finishedAt: now,
  });
}

/** Open a recorded session under an active access grant of this project. */
export async function openSession(
  projectId: string,
  opener: CommandActor,
  grantId: string,
  now: Date = new Date(),
): Promise<ServerOutcome<{ session: ServerSessionView }>> {
  const [grant] = await db
    .select()
    .from(serverAccessGrants)
    .where(and(eq(serverAccessGrants.projectId, projectId), eq(serverAccessGrants.id, grantId)));
  if (!grant)
    return { ok: false, refusals: [grantNotActiveRefusal(grantId, 'is not one of this project')] };
  if (grant.kind !== 'ssh_cert' && grant.kind !== 'root_session') {
    return {
      ok: false,
      refusals: [grantNotActiveRefusal(grantId, `is a ${grant.kind} grant, which opens no shell`)],
    };
  }
  if (grant.revokedAt)
    return { ok: false, refusals: [grantNotActiveRefusal(grantId, 'was revoked')] };
  if (grant.state !== 'active' || !grantStands(grant, now)) {
    return {
      ok: false,
      refusals: [
        grantNotActiveRefusal(
          grantId,
          grant.state === 'active' ? 'has ended' : `is ${grant.state}, not active`,
        ),
      ],
    };
  }
  const [row] = await db
    .insert(serverSessions)
    .values({
      projectId,
      serverId: grant.serverId,
      serverName: grant.serverName,
      environment: grant.environment,
      grantId: grant.id,
      level: grant.kind === 'root_session' ? 'root' : 'shell',
      actorId: grant.granteeId,
      openedBy: opener.id,
      startedAt: now,
    })
    .returning();
  if (!row) throw new Error('a session insert returned no row');
  return { ok: true, session: await one(row) };
}

const MARK = ' …[cut]';

/**
 * What a session records is host output and typed lines, verbatim, so it is masked, never refused:
 * the agent cannot rewrite what a shell printed, and a refused entry would drop the history (a
 * refused line report would leave its line running until the lease closes it failed). The masking
 * is the order screen (`secretValueIn`, the one function an order's params and notes get): a line
 * it flags is replaced by a marker naming the rule, and a text it flags only across lines is
 * replaced whole.
 */
export function maskedByOrderRules(text: string): string {
  const mark = (rule: string) => `[Filtered: ${rule}]`;
  const lines = text.split('\n').map((line) => {
    const hit = line.trim() ? secretValueIn(line) : null;
    return hit ? mark(hit.rule) : line;
  });
  const masked = lines.join('\n');
  const across = secretValueIn(masked);
  return across ? mark(across.rule) : masked;
}

/** An entry as it is stored: secrets masked first, then the length cap, so a cut never splits a secret open. */
export function storedText(text: string): string {
  const clean = maskedByOrderRules(scrubLogText(text));
  return clean.length > SERVER_SESSION_LIMITS.entryChars
    ? `${clean.slice(0, SERVER_SESSION_LIMITS.entryChars)}${MARK}`
    : clean;
}

/** End a session, cut or closed, and leave its history row. */
async function end(
  row: Row,
  grant: Grant | null,
  state: Exclude<ServerSessionState, 'open'>,
  reason: string | null,
  now: Date,
): Promise<Row | null> {
  const [done] = await db
    .update(serverSessions)
    .set({ state, endReason: reason, endedAt: now })
    .where(and(eq(serverSessions.id, row.id), eq(serverSessions.state, 'open')))
    .returning();
  if (!done) return null;
  // the lines not yet run die with the session, and their raw orders with them
  await db
    .update(serverSessionLines)
    .set({ state: 'cancelled', line: null, finishedAt: now })
    .where(
      and(
        eq(serverSessionLines.sessionId, done.id),
        inArray(serverSessionLines.state, ['pending', 'running']),
      ),
    );
  await ledger(
    done,
    grant,
    state === 'closed',
    state === 'closed'
      ? `${done.level} session closed after ${done.entryCount} recorded entries`
      : `${done.level} session cut after ${done.entryCount} recorded entries: ${reason}`,
    now,
  );
  return done;
}

/** Cut every open session under these grants at once (a revoke); returns how many were cut. */
export async function cutSessionsOfGrants(
  grantIds: string[],
  reason: string,
  now: Date = new Date(),
): Promise<number> {
  if (grantIds.length === 0) return 0;
  const open = await db
    .select()
    .from(serverSessions)
    .where(and(inArray(serverSessions.grantId, grantIds), eq(serverSessions.state, 'open')));
  let cut = 0;
  for (const row of open) if (await end(row, null, 'cut', reason, now)) cut += 1;
  return cut;
}

/** The session as it stands now: one whose grant revoked or ended is cut here, so a caller never acts on a stale `open`. */
export async function sessionStanding(
  projectId: string,
  id: string,
  now: Date = new Date(),
): Promise<Row | null> {
  const row = await rowOf(projectId, id);
  if (row?.state !== 'open') return row;
  const [grant] = await db
    .select()
    .from(serverAccessGrants)
    .where(eq(serverAccessGrants.id, row.grantId));
  if (grant && grantStands(grant, now)) return row;
  const why = grant?.revokedAt ? 'its grant was revoked' : 'its grant has ended';
  return (await end(row, grant ?? null, 'cut', why, now)) ?? (await rowOf(projectId, id));
}

/** Record what was typed and answered; a session whose grant ended is cut here, and the entries refused. */
export async function appendEntries(
  projectId: string,
  id: string,
  append: ServerSessionAppend,
  now: Date = new Date(),
): Promise<ServerOutcome<{ session: ServerSessionView; recorded: number }>> {
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [unknownRefusal(id)] };
  if (row.state !== 'open')
    return { ok: false, refusals: [notOpenRefusal(id, row.state, row.endReason)] };
  const [grant] = await db
    .select()
    .from(serverAccessGrants)
    .where(eq(serverAccessGrants.id, row.grantId));
  if (!grant || !grantStands(grant, now)) {
    const why = grant?.revokedAt ? 'its grant was revoked' : 'its grant has ended';
    const cut = (await end(row, grant ?? null, 'cut', why, now)) ?? row;
    return { ok: false, refusals: [notOpenRefusal(id, 'cut', cut.endReason ?? why)] };
  }
  if (row.entryCount + append.entries.length > SERVER_SESSION_LIMITS.entries) {
    return {
      ok: false,
      refusals: [
        refusal(
          'SERVER_SESSION_TOO_LARGE',
          '/entries',
          `session ${id} keeps at most ${SERVER_SESSION_LIMITS.entries} entries and holds ${row.entryCount}; close it and open another`,
        ),
      ],
    };
  }
  const done = await db.transaction(async (tx) => {
    const [bumped] = await tx
      .update(serverSessions)
      .set({ entryCount: sql`${serverSessions.entryCount} + ${append.entries.length}` })
      .where(and(eq(serverSessions.id, id), eq(serverSessions.state, 'open')))
      .returning();
    if (!bumped) return null;
    const first = bumped.entryCount - append.entries.length;
    await tx.insert(serverSessionEntries).values(
      append.entries.map((e, i) => ({
        sessionId: id,
        seq: first + i,
        kind: e.kind,
        text: storedText(e.text),
        at: e.at ? new Date(e.at) : now,
      })),
    );
    return bumped;
  });
  if (!done) {
    const again = await rowOf(projectId, id);
    return {
      ok: false,
      refusals: [notOpenRefusal(id, again?.state ?? 'gone', again?.endReason ?? null)],
    };
  }
  return { ok: true, session: await one(done), recorded: append.entries.length };
}

/** The agent (or the grantee) ends the session normally. */
export async function closeSession(
  projectId: string,
  id: string,
  now: Date = new Date(),
): Promise<ServerOutcome<{ session: ServerSessionView }>> {
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [unknownRefusal(id)] };
  if (row.state !== 'open') return { ok: true, session: await one(row) };
  const [grant] = await db
    .select()
    .from(serverAccessGrants)
    .where(eq(serverAccessGrants.id, row.grantId));
  const done = await end(row, grant ?? null, 'closed', null, now);
  return { ok: true, session: await one(done ?? (await rowOf(projectId, id)) ?? row) };
}

/** The project's sessions, newest first. */
export async function sessionsOfProject(
  projectId: string,
  filter: {
    server?: string | undefined;
    state?: ServerSessionState | undefined;
    limit?: number | undefined;
  } = {},
): Promise<ServerSessionView[]> {
  const rows = await db
    .select()
    .from(serverSessions)
    .where(
      and(
        eq(serverSessions.projectId, projectId),
        filter.server ? eq(serverSessions.serverName, filter.server) : undefined,
        filter.state ? eq(serverSessions.state, filter.state) : undefined,
      ),
    )
    .orderBy(desc(serverSessions.startedAt), desc(serverSessions.id))
    .limit(filter.limit ?? SERVER_SESSION_LIMITS.list);
  return viewsOf(rows);
}

/** One session with its recorded entries, in order. */
export async function sessionDetail(
  projectId: string,
  id: string,
  after = -1,
): Promise<ServerOutcome<ServerSessionDetailResponse>> {
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [unknownRefusal(id)] };
  const entries = await db
    .select()
    .from(serverSessionEntries)
    .where(and(eq(serverSessionEntries.sessionId, id), gt(serverSessionEntries.seq, after)))
    .orderBy(asc(serverSessionEntries.seq))
    .limit(SERVER_SESSION_LIMITS.entries);
  return {
    ok: true,
    session: await one(row),
    entries: entries.map((e) => ({
      seq: e.seq,
      kind: e.kind,
      text: maskedByOrderRules(e.text),
      at: e.at.toISOString(),
    })),
  };
}
