// A command row as its history reads it: who by name, and every stored value withheld or masked.

import type { ServerCommandView } from '@forge/contracts/servers';
import { inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { type serverCommands, servers } from '../db/schema-servers.js';
import { maskedByOrderRules, maskedObject } from './masking.js';
import { withheldFailure, withheldObject, withheldText } from './report-shapes.js';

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

export async function viewsOf(rows: Row[]): Promise<ServerCommandView[]> {
  const names = await namesOf(rows.flatMap((r) => [r.actorId, r.approverId]));
  const kinds = await kindsOf(rows.map((r) => r.serverName));
  return rows.map((r) => viewOf(r, names, kinds));
}
