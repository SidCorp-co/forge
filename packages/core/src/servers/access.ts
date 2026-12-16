// Scoped access grants (ISS-1847, REQ-126 BC-27, BC-28): an agent asks for a read-only database
// account or a deploy-and-logs token for named apps of its own project's machine; a holder of
// servers.approve decides; the infra agent claims the approved grant, mints the credential on its
// host and reports only an opaque handle and the host path the grantee reads it from. Core holds no
// credential: the row has no column for one, a report that looks like one is refused, and the
// issue and the revoke are each one row of the history ledger.

import {
  SERVER_ACCESS_LIMITS,
  SERVER_COMMAND_LIMITS,
  type ServerAccessClaimResponse,
  type ServerAccessDropped,
  type ServerAccessGrantView,
  type ServerAccessReport,
  type ServerAccessRequest,
  type ServerAccessState,
} from '@forge/contracts/servers';
import { and, desc, eq, inArray, isNotNull, isNull, lt, lte, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { serverAccessGrants, serverCommands } from '../db/schema-servers.js';
import { env } from '../lib/env.js';
import type { Refusal } from '../lib/refusal.js';
import { actorFor, can, projectResource } from '../permissions/index.js';
import { listProjectHeads } from '../projects/index.js';
import {
  accessExpiryRefusal,
  accessKindRefusal,
  accessNotDroppableRefusal,
  accessNotIssuingRefusal,
  accessNotReadyRefusal,
  accessNotWaitingRefusal,
  accessSelfApprovalRefusal,
  accessSignatureRefusal,
  accessUnknownRefusal,
  certExpiryRefusal,
  certNotRevocableRefusal,
  expiryRequiredRefusal,
  reportCertificateRefusal,
  reportSecretRefusal,
  scopeFault,
  shellNotHeldRefusal,
} from './access-rules.js';
import type { CommandActor } from './commands.js';
import { claimCutoff, LEASE_ACCESS_RESULT } from './rules.js';
import { resolveServer, type ServerOutcome } from './service.js';
import { signatureMatches, signCommand } from './signature.js';

type Row = typeof serverAccessGrants.$inferSelect;
type Outcome = ServerOutcome<{ grant: ServerAccessGrantView }>;

async function viewsOf(rows: Row[], now: Date): Promise<ServerAccessGrantView[]> {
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
    scope: r.scope,
    grantee: { id: r.granteeId, name: names.get(r.granteeId) ?? r.granteeId },
    approver: r.approverId
      ? { id: r.approverId, name: names.get(r.approverId) ?? r.approverId }
      : null,
    decisionNote: r.decisionNote,
    state: stateOf(r, now),
    handle: r.handle,
    handoffPath: r.handoffPath,
    certificate: r.certificate,
    result: r.result,
    expiresAt: r.expiresAt.toISOString(),
    issuedAt: r.issuedAt?.toISOString() ?? null,
    revokedAt: r.revokedAt?.toISOString() ?? null,
    droppedAt: r.droppedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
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

function signedOf(row: Row) {
  return {
    id: row.id,
    projectId: row.projectId,
    serverName: row.serverName,
    environment: row.environment,
    action: `access:${row.kind}`,
    params: { scope: row.scope, expiresAt: row.expiresAt.toISOString(), granteeId: row.granteeId },
  };
}

async function rowOf(projectId: string, id: string): Promise<Row | null> {
  const [row] = await db
    .select()
    .from(serverAccessGrants)
    .where(and(eq(serverAccessGrants.projectId, projectId), eq(serverAccessGrants.id, id)));
  return row ?? null;
}

async function one(row: Row, now: Date): Promise<ServerAccessGrantView> {
  const [grant] = await viewsOf([row], now);
  if (!grant) throw new Error('an access grant has no view');
  return grant;
}

/** One history row for an issue or a revoke: who, which machine, what scope, what happened. */
async function ledger(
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

/**
 * A grant the agent claimed and never reported stands `issuing` for good unless someone closes it
 * (a lease, ISS-1847's open debt). Reading a project's grants closes the lapsed ones failed, with the
 * history line a failed issue leaves, naming why.
 */
export async function reapStaleAccess(projectId: string, now: Date = new Date()): Promise<number> {
  const reaped = await db
    .update(serverAccessGrants)
    .set({ state: 'failed', result: LEASE_ACCESS_RESULT })
    .where(
      and(
        eq(serverAccessGrants.projectId, projectId),
        eq(serverAccessGrants.state, 'issuing'),
        lt(serverAccessGrants.claimedAt, claimCutoff(now)),
      ),
    )
    .returning();
  for (const row of reaped)
    await ledger(
      row,
      'grant_access',
      { id: null },
      false,
      `not issued: ${LEASE_ACCESS_RESULT}`,
      now,
    );
  return reaped.length;
}

/** The project's access grants, newest first; with `drop` the ended ones whose credential is still on the host. */
export async function accessOfProject(
  projectId: string,
  filter: { state?: ServerAccessState | undefined; drop?: 'pending' | undefined } = {},
  now: Date = new Date(),
): Promise<ServerAccessGrantView[]> {
  await reapStaleAccess(projectId, now);
  const rows = await db
    .select()
    .from(serverAccessGrants)
    .where(
      and(
        eq(serverAccessGrants.projectId, projectId),
        filter.state ? eq(serverAccessGrants.state, filter.state) : undefined,
        filter.drop
          ? and(
              isNotNull(serverAccessGrants.handle),
              isNull(serverAccessGrants.droppedAt),
              or(isNotNull(serverAccessGrants.revokedAt), lte(serverAccessGrants.expiresAt, now)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(serverAccessGrants.createdAt), desc(serverAccessGrants.id))
    .limit(SERVER_COMMAND_LIMITS.list);
  return viewsOf(rows, now);
}

/** When a request ends: an ssh_cert lasts the hour from now (or less, if it asks for less); any other kind names it. */
function expiryOf(request: ServerAccessRequest, now: Date): { at: Date } | { refusal: Refusal } {
  if (request.kind !== 'ssh_cert') {
    if (request.expiresAt === undefined) return { refusal: expiryRequiredRefusal(request.kind) };
    const at = new Date(request.expiresAt);
    const late = accessExpiryRefusal(at, now);
    return late ? { refusal: late } : { at };
  }
  const longest = new Date(now.getTime() + SERVER_ACCESS_LIMITS.sshCertMinutes * 60_000);
  if (request.expiresAt === undefined) return { at: longest };
  const at = new Date(request.expiresAt);
  const late = accessExpiryRefusal(at, now);
  if (late) return { refusal: late };
  return at.getTime() > longest.getTime()
    ? { refusal: certExpiryRefusal(SERVER_ACCESS_LIMITS.sshCertMinutes) }
    : { at };
}

/** Ask for a scoped credential on one of the project's own machines; it waits for servers.approve, an ssh_cert for none. */
export async function requestAccess(
  projectId: string,
  actor: CommandActor,
  request: ServerAccessRequest,
  now: Date = new Date(),
): Promise<Outcome> {
  const cert = request.kind === 'ssh_cert';
  if (
    cert &&
    !(await can(actorFor(actor.id, actor.agency), 'servers.shell', projectResource(projectId)))
  ) {
    const [head] = await listProjectHeads([projectId]);
    return { ok: false, refusals: [shellNotHeldRefusal(head?.slug ?? projectId)] };
  }
  const found = await resolveServer(projectId, request.server);
  if (!found.ok) return found;
  const { server } = found;
  const unsupported = accessKindRefusal(server.name, server.kind, request.kind);
  if (unsupported) return { ok: false, refusals: [unsupported] };
  const scoped = scopeFault(request.kind, request.scope);
  if ('refusal' in scoped) return { ok: false, refusals: [scoped.refusal] };
  const expiresAt = expiryOf(request, now);
  if ('refusal' in expiresAt) return { ok: false, refusals: [expiresAt.refusal] };
  const [row] = await db
    .insert(serverAccessGrants)
    .values({
      projectId,
      serverId: server.id,
      serverName: server.name,
      environment: server.environment,
      kind: request.kind,
      scope: scoped.scope,
      // a certificate is the shell permission's own act: nothing waits behind it
      state: cert ? 'approved' : 'waiting_approval',
      decisionNote: cert
        ? 'asked by a holder of servers.shell; no approval waits behind a certificate'
        : null,
      granteeId: actor.id,
      granteeAgency: actor.agency,
      expiresAt: expiresAt.at,
    })
    .returning();
  if (!row) throw new Error('an access grant insert returned no row');
  return { ok: true, grant: await one(row, now) };
}

async function decide(
  projectId: string,
  id: string,
  approver: CommandActor,
  decision: 'approved' | 'rejected',
  note: string | undefined,
  now: Date,
): Promise<Outcome> {
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [accessUnknownRefusal(id)] };
  if (row.state !== 'waiting_approval' || row.revokedAt) {
    return { ok: false, refusals: [accessNotWaitingRefusal(id, stateOf(row, now))] };
  }
  if (decision === 'approved' && row.granteeId === approver.id && row.granteeAgency === 'agent') {
    return { ok: false, refusals: [accessSelfApprovalRefusal(id)] };
  }
  const [done] = await db
    .update(serverAccessGrants)
    .set({ state: decision, approverId: approver.id, decisionNote: note ?? null })
    .where(and(eq(serverAccessGrants.id, id), eq(serverAccessGrants.state, 'waiting_approval')))
    .returning();
  if (!done) {
    const again = await rowOf(projectId, id);
    return { ok: false, refusals: [accessNotWaitingRefusal(id, again?.state ?? 'gone')] };
  }
  return { ok: true, grant: await one(done, now) };
}

export const approveAccess = (
  projectId: string,
  id: string,
  approver: CommandActor,
  note?: string,
  now: Date = new Date(),
) => decide(projectId, id, approver, 'approved', note, now);

export const rejectAccess = (
  projectId: string,
  id: string,
  approver: CommandActor,
  note?: string,
  now: Date = new Date(),
) => decide(projectId, id, approver, 'rejected', note, now);

/** The infra agent takes an approved grant to mint its credential, once; a revoked or expired one is not claimed. */
export async function claimAccess(
  projectId: string,
  id: string,
  now: Date = new Date(),
): Promise<ServerOutcome<ServerAccessClaimResponse>> {
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [accessUnknownRefusal(id)] };
  if (row.state !== 'approved' || stateOf(row, now) !== 'approved') {
    return { ok: false, refusals: [accessNotReadyRefusal(id, stateOf(row, now))] };
  }
  const [claimed] = await db
    .update(serverAccessGrants)
    .set({ state: 'issuing', claimedAt: now })
    .where(and(eq(serverAccessGrants.id, id), eq(serverAccessGrants.state, 'approved')))
    .returning();
  if (!claimed) {
    const again = await rowOf(projectId, id);
    return { ok: false, refusals: [accessNotReadyRefusal(id, again?.state ?? 'gone')] };
  }
  return {
    ok: true,
    grant: await one(claimed, now),
    signature: signCommand(env.JWT_SECRET, signedOf(claimed)),
  };
}

/** The agent's result: the handle and host path of the minted credential, or why it was not minted. */
export async function reportAccess(
  projectId: string,
  id: string,
  report: ServerAccessReport,
  now: Date = new Date(),
): Promise<Outcome> {
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [accessUnknownRefusal(id)] };
  if (row.state !== 'issuing')
    return { ok: false, refusals: [accessNotIssuingRefusal(id, row.state)] };
  if (!signatureMatches(signCommand(env.JWT_SECRET, signedOf(row)), report.signature)) {
    return { ok: false, refusals: [accessSignatureRefusal(id)] };
  }
  const leak = reportSecretRefusal('/result', report.result);
  if (leak) return { ok: false, refusals: [leak] };
  const cert = row.kind === 'ssh_cert';
  if (cert && report.certificate !== undefined) {
    const bad = reportCertificateRefusal(report.certificate);
    if (bad) return { ok: false, refusals: [bad] };
  }
  const minted = report.ok && report.handle && (cert ? report.certificate : report.handoffPath);
  const [done] = await db
    .update(serverAccessGrants)
    .set({
      state: minted ? 'active' : 'failed',
      handle: report.handle ?? null,
      handoffPath: report.handoffPath ?? null,
      certificate: cert && minted ? (report.certificate?.trim() ?? null) : null,
      result: report.result,
      issuedAt: minted ? now : null,
      // the host keeps no certificate, so there is nothing for the agent to drop when it ends
      droppedAt: cert && minted ? now : null,
    })
    .where(and(eq(serverAccessGrants.id, id), eq(serverAccessGrants.state, 'issuing')))
    .returning();
  if (!done) {
    const again = await rowOf(projectId, id);
    return { ok: false, refusals: [accessNotIssuingRefusal(id, again?.state ?? 'gone')] };
  }
  await ledger(
    done,
    'grant_access',
    { id: null },
    Boolean(minted),
    minted
      ? cert
        ? `issued ssh certificate ${done.handle} for login ${String((done.scope as { principal?: unknown }).principal)} until ${done.expiresAt.toISOString()}; the machine refuses it after that`
        : `issued credential ${done.handle} (${done.kind}) until ${done.expiresAt.toISOString()}; read on the host at ${done.handoffPath}`
      : `not issued: ${report.result}`,
    now,
  );
  return { ok: true, grant: await one(done, now) };
}

/** Revoke: from this moment the grant is ended, and the agent drops the credential on its host. */
export async function revokeAccess(
  projectId: string,
  id: string,
  by: CommandActor,
  now: Date = new Date(),
): Promise<Outcome> {
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [accessUnknownRefusal(id)] };
  if (row.revokedAt) return { ok: true, grant: await one(row, now) };
  if (row.kind === 'ssh_cert' && row.handle) {
    return { ok: false, refusals: [certNotRevocableRefusal(id, row.expiresAt)] };
  }
  const [kept] = await db
    .update(serverAccessGrants)
    .set({ revokedAt: now, revokedBy: by.id })
    .where(and(eq(serverAccessGrants.id, id), isNull(serverAccessGrants.revokedAt)))
    .returning();
  const done = kept ?? row;
  if (kept) {
    await ledger(
      done,
      'revoke_access',
      by,
      true,
      done.handle
        ? `revoked ${done.kind} credential ${done.handle}; the agent drops it on the host`
        : `revoked ${done.kind} grant before any credential was issued`,
      now,
    );
  }
  return { ok: true, grant: await one(done, now) };
}

/** The agent confirms it dropped the credential of an ended grant on its host. */
export async function droppedAccess(
  projectId: string,
  id: string,
  report: ServerAccessDropped,
  now: Date = new Date(),
): Promise<Outcome> {
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [accessUnknownRefusal(id)] };
  const ended = row.revokedAt !== null || row.expiresAt.getTime() <= now.getTime();
  if (!ended) {
    return {
      ok: false,
      refusals: [
        accessNotDroppableRefusal(
          id,
          'is still active; a credential is dropped after its grant is revoked or expired',
        ),
      ],
    };
  }
  if (!row.handle) {
    return {
      ok: false,
      refusals: [
        accessNotDroppableRefusal(id, 'was never issued, so no credential exists to drop'),
      ],
    };
  }
  const leak = reportSecretRefusal('/result', report.result);
  if (leak) return { ok: false, refusals: [leak] };
  if (!report.ok) return { ok: true, grant: await one(row, now) };
  const [done] = await db
    .update(serverAccessGrants)
    .set({ droppedAt: row.droppedAt ?? now })
    .where(eq(serverAccessGrants.id, id))
    .returning();
  return { ok: true, grant: await one(done ?? row, now) };
}
