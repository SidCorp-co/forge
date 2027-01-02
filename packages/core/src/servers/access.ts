// Scoped access grants (ISS-1847, REQ-126 BC-27, BC-28): an agent asks for a read-only database
// account or a deploy-and-logs token for named apps of its own project's machine; a holder of
// servers.approve decides; the infra agent claims the approved grant, mints the credential on its
// host and reports only an opaque handle and the host path the grantee reads it from. Core holds no
// credential: the row has no column for one, a report that looks like one is refused, and the
// issue and the revoke are each one row of the history ledger.

import { randomUUID } from 'node:crypto';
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
import { and, desc, eq, isNotNull, isNull, lt, lte, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverAccessGrants } from '../db/schema-servers.js';
import { env } from '../lib/env.js';
import type { Refusal } from '../lib/refusal.js';
import { actorFor, can, projectResource } from '../permissions/index.js';
import { listProjectHeads } from '../projects/index.js';
import {
  ledger,
  machineKinds,
  type Outcome,
  one,
  rowOf,
  signedOf,
  stateOf,
  viewsOf,
} from './access-rows.js';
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
  agentRootRefusal,
  appsOwnershipRefusal,
  certExpiryRefusal,
  expiryRequiredRefusal,
  reportCertificateRefusal,
  rootExpiryRefusal,
  rootNotClaimedRefusal,
  scopeFault,
  shellNotHeldRefusal,
  standingKindRefusal,
} from './access-rules.js';
import { renewStanding, revokeAccess } from './access-standing.js';
import { accessRoute, recordGrantedAccess } from './access-tier.js';
import { ordererToken } from './approval.js';
import { approverFault } from './approvers.js';
import type { CommandActor } from './commands.js';
import { serverNamed } from './read.js';
import { withheldText } from './report-shapes.js';
import { claimCutoff, LEASE_ACCESS_RESULT, textSecretFault } from './rules.js';
import { resolveServer, type ServerOutcome } from './service.js';
import { signatureMatches, signCommand } from './signature.js';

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
  filter: {
    state?: ServerAccessState | undefined;
    drop?: 'pending' | undefined;
    /** Only the grants this user holds. */
    granteeId?: string | undefined;
  } = {},
  now: Date = new Date(),
): Promise<ServerAccessGrantView[]> {
  await reapStaleAccess(projectId, now);
  await renewStanding(projectId, now);
  const rows = await db
    .select()
    .from(serverAccessGrants)
    .where(
      and(
        eq(serverAccessGrants.projectId, projectId),
        filter.granteeId ? eq(serverAccessGrants.granteeId, filter.granteeId) : undefined,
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
  if (request.kind === 'root_session') {
    const longest = new Date(now.getTime() + SERVER_ACCESS_LIMITS.rootSessionMinutes * 60_000);
    if (request.expiresAt === undefined) return { at: longest };
    const at = new Date(request.expiresAt);
    const late = accessExpiryRefusal(at, now);
    if (late) return { refusal: late };
    return at.getTime() > longest.getTime()
      ? { refusal: rootExpiryRefusal(SERVER_ACCESS_LIMITS.rootSessionMinutes) }
      : { at };
  }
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

const ROOT_OPEN = 'approved; a recorded root session may open';

const rootLedger = (
  row: typeof serverAccessGrants.$inferSelect,
  by: CommandActor,
  now: Date,
  how = 'approved',
) =>
  ledger(
    row,
    'grant_access',
    { id: by.id, agency: by.agency },
    true,
    `${how} a root session on ${row.serverName} until ${row.expiresAt.toISOString()}: ${String((row.scope as { reason?: unknown }).reason)}`,
    now,
  );

/** Ask for a scoped credential on the project's own machine: an agent's follows the tier policy, a person's waits for servers.approve, an ssh_cert for none. */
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
  const found = await resolveServer(projectId, request.server, request.service);
  if (!found.ok) return found;
  const { server } = found;
  const unsupported =
    accessKindRefusal(server.name, server.kind, request.kind) ??
    (request.kind === 'root_session' && actor.agency === 'agent'
      ? agentRootRefusal(server.name, server.kind, server.environment)
      : null);
  if (unsupported) return { ok: false, refusals: [unsupported] };
  const scoped = scopeFault(request.kind, request.scope);
  if ('refusal' in scoped) return { ok: false, refusals: [scoped.refusal] };
  if (request.kind === 'app_token') {
    const machine = await serverNamed(server.name);
    const [head] = await listProjectHeads([projectId]);
    const outside = appsOwnershipRefusal(
      scoped.scope,
      server.name,
      machine?.services ?? [],
      projectId,
      head?.slug ?? projectId,
    );
    if (outside) return { ok: false, refusals: [outside] };
  }
  if (request.standingDays !== undefined && !cert) {
    return { ok: false, refusals: [standingKindRefusal(request.kind)] };
  }
  const expiresAt = expiryOf(request, now);
  if ('refusal' in expiresAt) return { ok: false, refusals: [expiresAt.refusal] };
  const tier = await accessRoute(projectId, server, request.kind, actor.agency);
  if ('refusal' in tier) return { ok: false, refusals: [tier.refusal] };
  const id = randomUUID();
  const standing =
    request.standingDays === undefined
      ? {}
      : {
          standingId: id,
          standingUntil: new Date(now.getTime() + request.standingDays * 86_400_000),
        };
  const [row] = await db
    .insert(serverAccessGrants)
    .values({
      id,
      ...standing,
      projectId,
      serverId: server.id,
      serverName: server.name,
      environment: server.environment,
      kind: request.kind,
      scope: scoped.scope,
      // a certificate is the shell permission's own act: nothing waits behind it
      state: cert ? 'approved' : (tier.state ?? 'waiting_approval'),
      decisionNote: cert
        ? 'asked by a holder of servers.shell; no approval waits behind a certificate'
        : 'note' in tier
          ? tier.note
          : null,
      ...(tier.state === 'active' ? { issuedAt: now, droppedAt: now, result: ROOT_OPEN } : {}),
      ...('word' in tier && tier.word ? { approverId: tier.word.approvedBy } : {}),
      granteeId: actor.id,
      granteeAgency: actor.agency,
      granteeTokenId: ordererToken(actor.id),
      expiresAt: expiresAt.at,
    })
    .returning();
  if (!row) throw new Error('an access grant insert returned no row');
  if (tier.state !== null) await recordGrantedAccess(projectId, row, null, tier.word);
  if (tier.state === 'active') await rootLedger(row, actor, now, 'opened, under the tier policy,');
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
  const leak = textSecretFault(note, '/note');
  if (leak) return { ok: false, refusals: [leak] };
  const row = await rowOf(projectId, id);
  if (!row) return { ok: false, refusals: [accessUnknownRefusal(id)] };
  if (row.state !== 'waiting_approval' || row.revokedAt) {
    return { ok: false, refusals: [accessNotWaitingRefusal(id, stateOf(row, now))] };
  }
  if (decision === 'approved' && row.granteeId === approver.id && row.granteeAgency === 'agent') {
    return { ok: false, refusals: [accessSelfApprovalRefusal(id)] };
  }
  const outside = await approverFault([row.serverId], approver.id);
  if (outside) return { ok: false, refusals: [outside] };
  // a root session mints nothing: the approval is the grant, so it is active the moment it is given
  const opens = decision === 'approved' && row.kind === 'root_session';
  const [done] = await db
    .update(serverAccessGrants)
    .set({
      state: opens ? 'active' : decision,
      approverId: approver.id,
      decisionNote: note ?? null,
      ...(opens ? { issuedAt: now, droppedAt: now, result: ROOT_OPEN } : {}),
    })
    .where(and(eq(serverAccessGrants.id, id), eq(serverAccessGrants.state, 'waiting_approval')))
    .returning();
  if (!done) {
    const again = await rowOf(projectId, id);
    return { ok: false, refusals: [accessNotWaitingRefusal(id, again?.state ?? 'gone')] };
  }
  if (decision === 'approved') await recordGrantedAccess(projectId, done, approver.id);
  if (opens) await rootLedger(done, { id: approver.id, agency: approver.agency }, now);
  return { ok: true, grant: await one(done, now) };
}

export { revokeAccess };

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
  if (row.kind === 'root_session') {
    const kind = (await machineKinds([row.serverId])).get(row.serverId ?? '') ?? null;
    return { ok: false, refusals: [rootNotClaimedRefusal(id, stateOf(row, now), kind)] };
  }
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
  const cert = row.kind === 'ssh_cert';
  if (cert && report.certificate !== undefined) {
    const bad = reportCertificateRefusal(report.certificate);
    if (bad) return { ok: false, refusals: [bad] };
  }
  // the machine already issued (or failed to): what it reports is kept in typed shapes only, never refused
  const at = (field: string) => ({ kind: row.kind, action: 'grant', field });
  const result = withheldText(report.result, at('result'));
  // an app_token hands nothing over on the host: the grantee calls core, which relays to the agent (ISS-1960)
  const relayed = row.kind === 'app_token';
  const minted =
    report.ok && report.handle && (cert ? report.certificate : relayed || report.handoffPath);
  const [done] = await db
    .update(serverAccessGrants)
    .set({
      state: minted ? 'active' : 'failed',
      handle: report.handle ?? null,
      handoffPath: report.handoffPath ?? null,
      certificate:
        cert && minted && report.certificate !== undefined
          ? withheldText(report.certificate.trim(), at('certificate'))
          : null,
      result,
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
        : relayed
          ? `issued broker grant ${done.handle} (${done.kind}) until ${done.expiresAt.toISOString()}; called through core, nothing is handed over on the host`
          : `issued credential ${done.handle} (${done.kind}) until ${done.expiresAt.toISOString()}; read on the host at ${done.handoffPath}`
      : `not issued: ${result}`,
    now,
  );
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
  if (!row.handle) {
    return {
      ok: false,
      refusals: [
        accessNotDroppableRefusal(
          id,
          `was never issued (it is ${row.state}), so no credential exists to drop`,
        ),
      ],
    };
  }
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
  if (!report.ok) return { ok: true, grant: await one(row, now) };
  const [done] = await db
    .update(serverAccessGrants)
    .set({ droppedAt: row.droppedAt ?? now })
    .where(eq(serverAccessGrants.id, id))
    .returning();
  return { ok: true, grant: await one(done ?? row, now) };
}
