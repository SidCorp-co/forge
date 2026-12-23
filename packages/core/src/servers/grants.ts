// Auto grants of the server catalogue (ISS-1847, REQ-126 BC-23..26): a prod cell waits for the
// approval permission holder unless one grantee holds a time-limited Auto grant for it. The cell
// reads Waiting-approval by default; a grant is revoked at once; an expired one is simply not active.

import {
  SERVER_APPROVAL_ACTIONS,
  SERVER_AUTO_LIMITS,
  type ServerAutoGrantRequest,
  type ServerAutoGrantView,
  type ServerWriteAction,
  serverActionsOf,
} from '@forge/contracts/servers';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { serverAutoGrants } from '../db/schema-servers.js';
import { effectiveProjectRole } from '../lib/authz.js';
import type { Refusal } from '../lib/refusal.js';
import { tierDecisionOf } from '../project-config/index.js';
import { listProjectHeads } from '../projects/index.js';
import { approverFault } from './approvers.js';
import { serversOfProject } from './read.js';
import {
  autoDeniedRefusal,
  autoNotWaitingRefusal,
  autoServiceAloneRefusal,
  expiryFault,
  granteeRefusal,
  grantStateOf,
  grantUnknownRefusal,
} from './rules.js';
import { resolveServer, type ServerOutcome } from './service.js';

type Row = typeof serverAutoGrants.$inferSelect;

async function viewsOf(rows: Row[], now: Date): Promise<ServerAutoGrantView[]> {
  const ids = [
    ...new Set(rows.flatMap((r) => [r.granteeId, r.grantedBy]).filter((x) => x !== null)),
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
    environment: r.environment,
    action: r.action,
    server: r.serverName,
    service: r.serviceName,
    grantee: { id: r.granteeId, name: names.get(r.granteeId) ?? r.granteeId },
    grantedBy: r.grantedBy
      ? { id: r.grantedBy, name: names.get(r.grantedBy) ?? r.grantedBy }
      : null,
    expiresAt: r.expiresAt.toISOString(),
    state: grantStateOf(r, now),
    revokedAt: r.revokedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** The project's Auto cells: the active grants, or with `all` the expired and revoked too (BC-25); with a grantee, the ones that holder has. */
export async function grantsOfProject(
  projectId: string,
  all = false,
  now: Date = new Date(),
  granteeId?: string,
): Promise<ServerAutoGrantView[]> {
  const rows = await db
    .select()
    .from(serverAutoGrants)
    .where(
      and(
        eq(serverAutoGrants.projectId, projectId),
        granteeId ? eq(serverAutoGrants.granteeId, granteeId) : undefined,
      ),
    )
    .orderBy(desc(serverAutoGrants.createdAt));
  const views = await viewsOf(rows, now);
  return all ? views : views.filter((g) => g.state === 'active');
}

const isWriteAction = (a: string): a is ServerWriteAction =>
  !(SERVER_APPROVAL_ACTIONS as readonly string[]).includes(a);

/** What a grant is held to: the one service of the one machine named, or every machine of the cell; with the machines whose approvers must include the grantor. */
type Cell = { serverName: string | null; serviceName: string | null; machineIds: string[] };

async function cellOf(
  projectId: string,
  request: ServerAutoGrantRequest,
): Promise<{ refusal: Refusal } | Cell> {
  if (request.server) {
    const found = await resolveServer(projectId, request.server, request.service);
    if (!found.ok) {
      // a service left out where the project has several is a missing field, not a Deny cell
      const missing = found.refusals.find((r) => r.code === 'SERVER_SERVICE_REQUIRED');
      return {
        refusal: missing ?? autoDeniedRefusal(found.refusals.map((r) => r.detail).join('; ')),
      };
    }
    const { server, service } = found;
    if (server.environment !== request.environment) {
      return {
        refusal: autoDeniedRefusal(
          `server ${server.name} is a ${server.environment} machine, not ${request.environment}`,
        ),
      };
    }
    const takes = serverActionsOf(server.kind, server.environment).some(
      (a) => a.action === request.action,
    );
    return takes
      ? { serverName: server.name, serviceName: service.name, machineIds: [server.id] }
      : {
          refusal: autoDeniedRefusal(
            `server ${server.name} (${server.kind}) takes no ${request.action}`,
          ),
        };
  }
  if (request.service) return { refusal: autoServiceAloneRefusal(request.service) };
  const covered = (await serversOfProject(projectId)).filter(
    (s) =>
      s.services.some((v) => v.projectId === projectId) &&
      s.environment === request.environment &&
      serverActionsOf(s.kind, s.environment).some((a) => a.action === request.action),
  );
  if (covered.length > 0) {
    return { serverName: null, serviceName: null, machineIds: covered.map((s) => s.id) };
  }
  const [head] = await listProjectHeads([projectId]);
  return {
    refusal: autoDeniedRefusal(
      `project ${head?.slug ?? projectId} declares no ${request.environment} machine that takes ${request.action}, so that cell does not exist for it`,
    ),
  };
}

export async function grantAuto(
  projectId: string,
  grantor: { id: string },
  request: ServerAutoGrantRequest,
  now: Date = new Date(),
): Promise<ServerOutcome<{ grant: ServerAutoGrantView }>> {
  const { action } = request;
  if (action === 'root_session') {
    return {
      ok: false,
      refusals: [
        autoDeniedRefusal(
          'host root is one approved, recorded session of at most an hour and is never Auto, standing or renewed; each one is asked for with a reason and decided by a holder of servers.approve',
        ),
      ],
    };
  }
  if (!isWriteAction(action)) {
    return {
      ok: false,
      refusals: [
        autoDeniedRefusal(
          `${action} waits for the approval permission holder on every environment and is never Auto; each order is decided by a person`,
        ),
      ],
    };
  }
  const expiresAt = new Date(request.expiresAt);
  const late = expiryFault(expiresAt, now, SERVER_AUTO_LIMITS.maxDays);
  if (late) return { ok: false, refusals: [late] };
  const cell = await cellOf(projectId, request);
  if ('refusal' in cell) return { ok: false, refusals: [cell.refusal] };
  // a grant held to one machine is made only by one of its approvers; a grant for the whole cell
  // covers every machine it commands, another project's included, so by one named on each set
  const outside = await approverFault(cell.machineIds, grantor.id);
  if (outside) return { ok: false, refusals: [outside] };
  // a write waits for a person only where the project's policy says `approval` for the machine's tier
  const decision = await tierDecisionOf(
    projectId,
    { kind: 'server', name: request.server ?? null, serverEnvironment: request.environment },
    'write',
  );
  if (decision.reach !== 'approval') {
    return { ok: false, refusals: [autoNotWaitingRefusal(request.environment, decision.tier)] };
  }
  const access = await effectiveProjectRole(request.granteeId, projectId);
  if (!access?.role && !access?.grants.includes('servers.command')) {
    const [head] = await listProjectHeads([projectId]);
    return { ok: false, refusals: [granteeRefusal(request.granteeId, head?.slug ?? projectId)] };
  }
  const [row] = await db
    .insert(serverAutoGrants)
    .values({
      projectId,
      environment: request.environment,
      action,
      serverName: cell.serverName,
      serviceName: cell.serviceName,
      granteeId: request.granteeId,
      grantedBy: grantor.id,
      expiresAt,
    })
    .returning();
  if (!row) throw new Error('an auto grant insert returned no row');
  const [grant] = await viewsOf([row], now);
  if (!grant) throw new Error('an auto grant has no view');
  return { ok: true, grant };
}

/** Revoke a grant: from this moment no command runs under it, and a queued one is stopped at its claim. */
export async function revokeAuto(
  projectId: string,
  id: string,
  by: { id: string },
  now: Date = new Date(),
): Promise<ServerOutcome<{ grant: ServerAutoGrantView }>> {
  const [row] = await db
    .select()
    .from(serverAutoGrants)
    .where(and(eq(serverAutoGrants.projectId, projectId), eq(serverAutoGrants.id, id)));
  if (!row) return { ok: false, refusals: [grantUnknownRefusal(id)] };
  const [kept] = row.revokedAt
    ? [row]
    : await db
        .update(serverAutoGrants)
        .set({ revokedAt: now, revokedBy: by.id })
        .where(eq(serverAutoGrants.id, id))
        .returning();
  const [grant] = await viewsOf([kept ?? row], now);
  if (!grant) throw new Error('a revoked auto grant has no view');
  return { ok: true, grant };
}
