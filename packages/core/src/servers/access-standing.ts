// Revoking an access grant and renewing a standing certificate (ISS-1847, REQ-126 BC-8, BC-18,
// BC-24): the two acts that end or extend a grant's life.

import { SERVER_ACCESS_LIMITS, type ServerAccessState } from '@forge/contracts/servers';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverAccessGrants } from '../db/schema-servers.js';
import { actorFor, can, projectResource, requireDeclaredOn } from '../permissions/index.js';
import { ledger, type Outcome, one, type Row, rowOf } from './access-rows.js';
import { accessUnknownRefusal } from './access-rules.js';
import { cutSessionsOfGrants } from './sessions.js';

/**
 * Who may revoke a grant (ISS-1961): its own grantee, whose give-back only narrows authority and needs
 * no approval; anyone else needs `servers.approve`, refused by name as before. A grant the project
 * does not hold is answered by the revoke itself, after the same check, so an unknown id leaks
 * nothing to a caller who could not revoke it.
 */
export async function mayRevokeAccess(
  projectId: string,
  id: string,
  by: { id: string | null },
): Promise<void> {
  const row = by.id ? await rowOf(projectId, id) : null;
  if (row && by.id && row.granteeId === by.id) return;
  await requireDeclaredOn(
    projectId,
    by.id,
    'servers.approve',
    'revoke an access grant held by another account',
  );
}

/**
 * Revoke: from this moment the grant is ended and every open session under it is cut. A signed
 * certificate cannot be recalled, so it dies by its own expiry within the hour; a standing grant's
 * renewals stop, because the whole chain is revoked with it. The agent drops any other credential.
 */
export async function revokeAccess(
  projectId: string,
  id: string,
  by: { id: string | null; agency?: 'human' | 'agent' | null },
  now: Date = new Date(),
): Promise<Outcome> {
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [accessUnknownRefusal(id)] };
  if (row.revokedAt) return { ok: true, grant: await one(row, now) };
  const chain = row.standingId
    ? await db
        .select()
        .from(serverAccessGrants)
        .where(
          and(
            eq(serverAccessGrants.projectId, projectId),
            eq(serverAccessGrants.standingId, row.standingId),
          ),
        )
    : [row];
  const open = chain.filter((c) => c.revokedAt === null).map((c) => c.id);
  const revoked = await db
    .update(serverAccessGrants)
    .set({ revokedAt: now, revokedBy: by.id })
    .where(and(inArray(serverAccessGrants.id, open), isNull(serverAccessGrants.revokedAt)))
    .returning();
  const kept = revoked.find((r) => r.id === id);
  const cut = await cutSessionsOfGrants(
    chain.map((c) => c.id),
    `the grant was revoked at ${now.toISOString()}`,
    now,
  );
  const done = kept ?? row;
  const gave = by.id !== null && by.id === done.granteeId ? 'given back by the grantee: ' : '';
  if (kept) {
    await ledger(
      done,
      'revoke_access',
      by,
      true,
      done.kind === 'ssh_cert'
        ? `${gave}revoked ssh certificate access${done.standingId ? ' and its renewals' : ''}; ${cut} open session${cut === 1 ? '' : 's'} cut; a certificate already signed cannot be recalled and ends by ${chain.reduce((m, c) => (c.expiresAt > m ? c.expiresAt : m), done.expiresAt).toISOString()}`
        : done.handle
          ? `${gave}revoked ${done.kind} credential ${done.handle}; the agent drops it on the host; ${cut} open session${cut === 1 ? '' : 's'} cut`
          : `${gave}revoked ${done.kind} grant before any credential was issued; ${cut} open session${cut === 1 ? '' : 's'} cut`,
      now,
    );
  }
  return { ok: true, grant: await one(done, now) };
}

/**
 * A standing ssh_cert is renewed while it stands (BC-8, BC-18): when its hour certificate is within
 * minutes of its end (or already ended), core asks for the next one as an approved grant row the
 * infra agent signs like any other. The chain stops at `standing_until`, at a revoke, and when
 * its holder no longer holds servers.shell, which revokes it. No certificate is signed beyond the hour.
 */
export async function renewStanding(projectId: string, now: Date = new Date()): Promise<number> {
  const rows = await db
    .select()
    .from(serverAccessGrants)
    .where(
      and(
        eq(serverAccessGrants.projectId, projectId),
        eq(serverAccessGrants.kind, 'ssh_cert'),
        isNotNull(serverAccessGrants.standingId),
        isNull(serverAccessGrants.revokedAt),
      ),
    )
    .orderBy(desc(serverAccessGrants.createdAt));
  const heads = new Map<string, Row>();
  for (const r of rows) if (r.standingId && !heads.has(r.standingId)) heads.set(r.standingId, r);
  let renewed = 0;
  for (const head of heads.values()) {
    if (!head.standingUntil || head.standingUntil.getTime() <= now.getTime()) continue;
    if (!renewalDue(head, now)) continue;
    const holds = await can(
      actorFor(head.granteeId, head.granteeAgency),
      'servers.shell',
      projectResource(projectId),
    );
    if (!holds) {
      await revokeAccess(projectId, head.id, { id: null }, now);
      continue;
    }
    renewed += await renewOne(head, now);
  }
  return renewed;
}

/** Whether the newest certificate of a standing chain needs a successor now. */
export function renewalDue(
  head: { state: ServerAccessState; expiresAt: Date; createdAt: Date },
  now: Date,
): boolean {
  const soon = now.getTime() + SERVER_ACCESS_LIMITS.renewBeforeMinutes * 60_000;
  if (head.state === 'active') return head.expiresAt.getTime() <= soon;
  if (head.state === 'approved' || head.state === 'issuing') {
    return head.expiresAt.getTime() <= now.getTime();
  }
  // a renewal that failed is tried again after a few minutes, never on every poll
  return head.state === 'failed' && head.createdAt.getTime() <= now.getTime() - 5 * 60_000;
}

async function renewOne(head: Row, now: Date): Promise<number> {
  const standingId = head.standingId as string;
  const standingUntil = head.standingUntil as Date;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${standingId}))`);
    const [latest] = await tx
      .select()
      .from(serverAccessGrants)
      .where(eq(serverAccessGrants.standingId, standingId))
      .orderBy(desc(serverAccessGrants.createdAt))
      .limit(1);
    if (!latest || latest.id !== head.id || latest.revokedAt) return 0;
    const end = new Date(
      Math.min(
        now.getTime() + SERVER_ACCESS_LIMITS.sshCertMinutes * 60_000,
        standingUntil.getTime(),
      ),
    );
    await tx.insert(serverAccessGrants).values({
      projectId: head.projectId,
      serverId: head.serverId,
      serverName: head.serverName,
      environment: head.environment,
      kind: 'ssh_cert',
      scope: head.scope,
      state: 'approved',
      decisionNote: `renewed while the standing grant stands, until ${standingUntil.toISOString()}`,
      granteeId: head.granteeId,
      granteeAgency: head.granteeAgency,
      approverId: head.approverId,
      expiresAt: end,
      standingId,
      standingUntil,
    });
    return 1;
  });
}
