import type { ServerCommandView } from '@forge/contracts/servers';
import { inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { type serverCommands, servers } from '../db/schema-servers.js';
import { maskedByOrderRules, maskedObject } from './masking.js';
import {
  type ReportContext,
  withheldFailure,
  withheldObject,
  withheldText,
} from './report-shapes.js';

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

// Every stored value is withheld or masked in a view.
export async function kindsOf(names: string[]): Promise<Map<string, string>> {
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
    before: row.before === null ? null : shownBefore(row.before, at('before')),
    after: row.after === null ? null : withheldObject(row.after, at('after')),
    result: row.result === null ? null : shownResult(row, row.result, at('result')),
    exitCode: row.exitCode,
    read: row.readName,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

/** A stdout-to-secret result is core's own sentence, which names a length and a sha8 and no value. */
const STDOUT_RESULT =
  /^(\d+ bytes, sha8 [0-9a-f]{8}|no stdout reported); (not stored: [^\n]*|stored to secret:\/\/[a-z0-9-]+\/[a-z0-9-]+)$/;

export function shownResult(
  row: { state: string; params: Record<string, unknown> },
  result: string,
  ctx: ReportContext,
): string {
  if (row.params.stdoutTo !== undefined && STDOUT_RESULT.test(result)) return result;
  return (row.state === 'failed' ? withheldFailure : withheldText)(result, ctx);
}

export async function viewsOf(rows: Row[]): Promise<ServerCommandView[]> {
  const names = await namesOf(rows.flatMap((r) => [r.actorId, r.approverId]));
  const kinds = await kindsOf(rows.map((r) => r.serverName));
  return rows.map((r) => viewOf(r, names, kinds));
}

export function beforeUnread(action: string): { unread: string } {
  return {
    unread: `the machine's report of \`${action}\` carried no \`before\`, so what stood before it ran was not read`,
  };
}

export function shownBefore<T>(before: T, ctx: ReportContext): T | { unread: string } {
  const own = beforeUnread(ctx.action ?? '');
  const o = before as Record<string, unknown> | null;
  if (o && typeof o === 'object' && Object.keys(o).length === 1 && o.unread === own.unread) {
    return own;
  }
  return withheldObject(before, ctx);
}
