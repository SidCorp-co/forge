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
import { serverAutoGrants, servers } from '../db/schema-servers.js';
import { effectiveProjectRole } from '../lib/authz.js';
import type { Refusal } from '../lib/refusal.js';
import { tierDecisionOf } from '../project-config/index.js';
import { listProjectHeads } from '../projects/index.js';
import { approverFault } from './approvers.js';
import { serversOfProject } from './read.js';
import {
  autoDeniedRefusal,
  autoNotWaitingRefusal,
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

async function denial(projectId: string, request: ServerAutoGrantRequest): Promise<Refusal | null> {
  if (request.server) {
    const found = await resolveServer(projectId, request.server);
    if (!found.ok) return autoDeniedRefusal(found.refusals.map((r) => r.detail).join('; '));
    const { server } = found;
    if (server.environment !== request.environment) {
      return autoDeniedRefusal(
        `server ${server.name} is a ${server.environment} machine, not ${request.environment}`,
      );
    }
    const takes = serverActionsOf(server.kind, server.environment).some(
      (a) => a.action === request.action,
    );
    return takes
      ? null
      : autoDeniedRefusal(`server ${server.name} (${server.kind}) takes no ${request.action}`);
  }
  const own = (await serversOfProject(projectId)).filter((m) =>
    m.services.some((v) => v.projectId === projectId),
  );
  const covered = own.some(
    (s) =>
      s.environment === request.environment &&
      serverActionsOf(s.kind, s.environment).some((a) => a.action === request.action),
  );
  if (covered) return null;
  const [head] = await listProjectHeads([projectId]);
  return autoDeniedRefusal(
    `project ${head?.slug ?? projectId} declares no ${request.environment} machine that takes ${request.action}, so that cell does not exist for it`,
  );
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
  const denied = await denial(projectId, request);
  if (denied) return { ok: false, refusals: [denied] };
  // a cell for a machine with its own approver set is granted only by one of them; a project-wide
  // cell covers every machine of the project, so it is granted only by one named on each set
  const machines = await db
    .select({ id: servers.id })
    .from(servers)
    .where(
      request.server
        ? eq(servers.name, request.server)
        : and(eq(servers.projectId, projectId), eq(servers.environment, request.environment)),
    );
  const outside = await approverFault(
    machines.map((m) => m.id),
    grantor.id,
  );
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
