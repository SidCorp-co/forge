// What the access grant files share: the row, its view, the history line a grant leaves, and the
// finders (ISS-1847, REQ-126 BC-27, BC-28).

import type { ServerAccessGrantView, ServerAccessState } from '@forge/contracts/servers';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { serverAccessGrants, serverCommands } from '../db/schema-servers.js';
import { maskedByOrderRules, maskedObject } from './masking.js';
import { withheldText } from './report-shapes.js';
import type { ServerOutcome } from './service.js';

export type Row = typeof serverAccessGrants.$inferSelect;
export type Outcome = ServerOutcome<{ grant: ServerAccessGrantView }>;

export async function viewsOf(rows: Row[], now: Date): Promise<ServerAccessGrantView[]> {
  const ids = [
    ...new Set(rows.flatMap((r) => [r.granteeId, r.approverId]).filter((x) => x !== null)),
  ];
  const named =
    ids.length === 0
      ? []
      : await db
          .select({ id: users.id, name: users.displayName, email: users.email })
          .from(users)
          .where(inArray(users.id, ids as string[]));
  const names = new Map(named.map((u) => [u.id, u.name ?? u.email ?? u.id]));
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    server: r.serverName,
    environment: r.environment,
    kind: r.kind,
    scope: maskedObject(r.scope, { kind: r.kind, action: 'grant', field: 'scope' }),
    grantee: { id: r.granteeId, name: names.get(r.granteeId) ?? r.granteeId },
    approver: r.approverId
      ? { id: r.approverId, name: names.get(r.approverId) ?? r.approverId }
      : null,
    decisionNote:
      r.decisionNote === null
        ? null
        : maskedByOrderRules(r.decisionNote, { kind: r.kind, action: 'grant', field: 'note' }),
    state: stateOf(r, now),
    handle: r.handle,
    handoffPath: r.handoffPath,
    certificate:
      r.certificate === null
        ? null
        : withheldText(r.certificate, { kind: r.kind, action: 'grant', field: 'certificate' }),
    result:
      r.result === null
        ? null
        : maskedByOrderRules(r.result, { kind: r.kind, action: 'grant', field: 'result' }),
    expiresAt: r.expiresAt.toISOString(),
    issuedAt: r.issuedAt?.toISOString() ?? null,
    revokedAt: r.revokedAt?.toISOString() ?? null,
    droppedAt: r.droppedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    standing:
      r.standingUntil && r.standingId
        ? { until: r.standingUntil.toISOString(), chainId: r.standingId }
        : null,
  }));
}

/** Where a grant stands: a revoke ends it at once and an expiry as the clock passes it. */
export function stateOf(
  row: { state: ServerAccessState; revokedAt: Date | null; expiresAt: Date },
  now: Date,
): ServerAccessGrantView['state'] {
  if (row.revokedAt) return 'revoked';
  if (row.expiresAt.getTime() <= now.getTime() && row.state !== 'rejected') return 'expired';
  return row.state;
}

export function signedOf(row: Row) {
  return {
    id: row.id,
    projectId: row.projectId,
    serverName: row.serverName,
    environment: row.environment,
    action: `access:${row.kind}`,
    params: { scope: row.scope, expiresAt: row.expiresAt.toISOString(), granteeId: row.granteeId },
  };
}

export async function rowOf(projectId: string, id: string): Promise<Row | null> {
  const [row] = await db
    .select()
    .from(serverAccessGrants)
    .where(and(eq(serverAccessGrants.projectId, projectId), eq(serverAccessGrants.id, id)));
  return row ?? null;
}

export async function one(row: Row, now: Date): Promise<ServerAccessGrantView> {
  const [grant] = await viewsOf([row], now);
  if (!grant) throw new Error('an access grant has no view');
  return grant;
}

/** One history row for an issue or a revoke: who, which machine, what scope, what happened. */
export async function ledger(
  row: Row,
  action: 'grant_access' | 'revoke_access',
  by: { id: string | null; agency?: 'human' | 'agent' | null },
  ok: boolean,
  result: string,
  now: Date,
) {
  await db.insert(serverCommands).values({
    projectId: row.projectId,
    serverId: row.serverId,
    serverName: row.serverName,
    environment: row.environment,
    action,
    params: {
      grantId: row.id,
      kind: row.kind,
      scope: row.scope,
      expiresAt: row.expiresAt.toISOString(),
    },
    state: ok ? 'succeeded' : 'failed',
    mode: 'approved',
    actorId: action === 'grant_access' ? row.granteeId : by.id,
    actorAgency: action === 'grant_access' ? row.granteeAgency : (by.agency ?? null),
    approverId: row.approverId,
    grantId: null,
    result,
    decidedAt: now,
    finishedAt: now,
  });
}
