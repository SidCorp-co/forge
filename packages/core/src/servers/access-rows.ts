// What the access grant files share: the row, its view, the history line a grant leaves, and the
// finders (ISS-1847, REQ-126 BC-27, BC-28).

import type {
  ServerAccessGrantView,
  ServerAccessState,
  ServerKind,
} from '@forge/contracts/servers';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { serverAccessGrants, serverCommands, servers } from '../db/schema-servers.js';
import { rootSessionUse } from './access-rules.js';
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
  const kinds = await machineKinds(
    rows.filter((r) => r.kind === 'root_session').map((r) => r.serverId),
  );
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
    use: r.kind === 'root_session' ? rootSessionUse(kinds.get(r.serverId ?? '') ?? null) : null,
  }));
}

/** The kind of each machine named, read once for a page of grants; a machine no longer declared is absent. */
export async function machineKinds(ids: (string | null)[]): Promise<Map<string, ServerKind>> {
  const wanted = [...new Set(ids.filter((x): x is string => x !== null))];
  if (wanted.length === 0) return new Map();
  const found = await db
    .select({ id: servers.id, kind: servers.kind })
    .from(servers)
    .where(inArray(servers.id, wanted));
  return new Map(found.map((m) => [m.id, m.kind]));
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
