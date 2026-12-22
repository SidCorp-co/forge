/**
 * The one permission check (pattern v2 BC-20, ADR 0007): every who-may-act decision in core asks
 * `can(actor, permission, resource)` or one of its forms below, and nothing else reads a role, a
 * grant or a token for that purpose. Agency and authorship are never read. A list asks the same
 * question of every row at once through `visibleFilter`.
 *
 * A project permission is held when the actor's effective role holds it
 * (`@forge/contracts/permissions:ROLE_PERMISSIONS`) or its membership's grant names it, and the
 * token the request arrived on admits it: a write needs the token's `write` scope, and a permission
 * in `TOKEN_EXPLICIT_PERMISSIONS` (every approval among them) needs the token's grant to be full
 * (`*`) or to name it.
 * Only the resource's project decides today; its type and id are carried so that per-resource
 * permissions change no call site.
 */

import {
  ORG_ROLE_PERMISSIONS,
  type OrgPermission,
  type OrgResource,
  type Permission,
  type PermissionRefusal,
  PROJECT_PERMISSIONS,
  PROJECT_ROLES,
  type ProjectPermission,
  type ProjectResource,
  permissionVerb,
  ROLE_PERMISSIONS,
  TOKEN_EXPLICIT_PERMISSIONS,
  TOKEN_GRANT_EXCLUSIONS,
} from '@forge/contracts/permissions';
import { and, exists, inArray, or, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import { PAT_PERMISSION_ALL } from '../credentials/pat-permissions.js';
import { currentPatScope, fencedProjectIds } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import { rowsOf, uuidArray } from '../db/raw-sql.js';
import { rowsPerId, rowsPerProject } from '../db/read-memo.js';
import { type OrgMemberRole, organizationMembers, projectMembers } from '../db/schema.js';
import {
  effectiveProjectRole,
  loadOrgRole,
  loadProjectAccess,
  type ProjectAccess,
} from '../lib/authz.js';
import { RefusalError } from '../lib/refusal.js';
import { forbidden } from '../middleware/route-errors.js';
import type { Actor } from './actor.js';
import { permissionsPort } from './ports.js';

/** What a project decision reads: the effective role and the membership's grant. */
export type PermissionFacts = Pick<ProjectAccess, 'projectId' | 'role' | 'grants'>;

export type PermissionActor = Actor;

/** A project-wide resource: the project itself, for a check no narrower row answers. */
export const projectResource = (projectId: string): ProjectResource => ({
  type: 'project',
  id: projectId,
  projectId,
});

export const orgResource = (orgId: string): OrgResource => ({ type: 'org', id: orgId });

/** Whether a grant names a permission that excludes `permission` (`TOKEN_GRANT_EXCLUSIONS`). */
export function grantExcludes(
  grant: readonly string[] | null | undefined,
  permission: Permission,
): boolean {
  return (grant ?? []).some((g) =>
    (TOKEN_GRANT_EXCLUSIONS[g as Permission] ?? []).includes(permission),
  );
}

function tokenAdmits(permission: Permission): boolean {
  const token = currentPatScope();
  if (!token) return true;
  if (grantExcludes(token.grant, permission)) return false;
  if (permissionVerb(permission) !== 'read' && token.scopes && !token.scopes.includes('write')) {
    return false;
  }
  if (TOKEN_EXPLICIT_PERMISSIONS.includes(permission))
    return grantNamesOrIsFull(token.grant, permission);
  return true;
}

/** A full grant holds what its holder holds (REQ-27 BC-4); a named one only what it names. */
function grantNamesOrIsFull(grant: readonly string[] | null | undefined, permission: Permission) {
  return (grant ?? []).some((g) => g === PAT_PERMISSION_ALL || g === permission);
}

export function holds(facts: PermissionFacts, permission: ProjectPermission): boolean {
  // a role-less account holds only what its grant names (`lib/authz.ts:provideAccountGrants`)
  const byRole = facts.role !== null && ROLE_PERMISSIONS[facts.role].includes(permission);
  const held = byRole || facts.grants.includes(permission);
  return held && tokenAdmits(permission);
}

export function holdsOrg(role: OrgMemberRole | null, permission: OrgPermission): boolean {
  if (role === null) return false;
  return ORG_ROLE_PERMISSIONS[role].includes(permission) && tokenAdmits(permission);
}

/** Every project permission the facts hold, for a read that reports what its viewer may do. */
export function heldPermissions(facts: PermissionFacts): ProjectPermission[] {
  const all = new Set<ProjectPermission>(facts.role ? ROLE_PERMISSIONS[facts.role] : []);
  for (const g of facts.grants) all.add(g as ProjectPermission);
  return [...all].filter((p) => holds(facts, p));
}

const rolesHolding = (permission: ProjectPermission) =>
  PROJECT_ROLES.filter((r) => ROLE_PERMISSIONS[r].includes(permission));

export function permissionRefusal(
  facts: PermissionFacts,
  permission: ProjectPermission,
  act?: string,
): PermissionRefusal | null {
  if (holds(facts, permission)) return null;
  const scope = currentPatScope();
  const holders = rolesHolding(permission);
  const by = holders.length > 0 ? `the ${holders.join(' or ')} role or ` : '';
  // a token fenced to other projects reads as holding no role here whatever its holder holds, so the refusal names the fence rather than a role the holder may have
  if (scope?.projectIds && !scope.projectIds.includes(facts.projectId)) {
    return {
      code: 'PERMISSION_FORBIDDEN',
      path: '',
      detail: `${act ? `${act} needs` : 'This needs'} ${permission} on project ${facts.projectId}, and this token is fenced to other projects, so it holds nothing there whatever its holder's role; send it with a token whose project list names project ${facts.projectId}.`,
      permission,
      scope: { kind: 'project', id: facts.projectId },
    };
  }
  const held = facts.role ?? 'no role';
  const grant = facts.grants.length > 0 ? ` and a grant of ${facts.grants.join(', ')}` : '';
  const excluded = scope && grantExcludes(scope.grant, permission);
  const token = excluded
    ? ` This token's grant names ${scope.grant?.filter((g) => (TOKEN_GRANT_EXCLUSIONS[g as Permission] ?? []).includes(permission)).join(', ')}, and a token naming that never holds ${permission}: an observer credential cannot write or decide the design it reads.`
    : scope &&
        TOKEN_EXPLICIT_PERMISSIONS.includes(permission) &&
        !grantNamesOrIsFull(scope.grant, permission)
      ? ` A named token grant holds ${permission} only where it names it; mint one naming it, or one granted '${PAT_PERMISSION_ALL}', which holds everything its holder's role holds.`
      : '';
  return {
    code: 'PERMISSION_FORBIDDEN',
    path: '',
    detail: `${act ? `${act} needs` : 'This needs'} ${permission} on project ${facts.projectId}; the caller holds ${held}${grant} there, and ${permission} is held by ${by}a membership grant naming it (an org owner or admin holds admin on every project of the org).${token}`,
    permission,
    scope: { kind: 'project', id: facts.projectId },
  };
}

function orgRefusal(
  orgId: string,
  role: OrgMemberRole,
  permission: OrgPermission,
): PermissionRefusal {
  return {
    code: 'PERMISSION_FORBIDDEN',
    path: '',
    detail: `This needs ${permission} on organization ${orgId}; the caller is an org ${role} there.`,
    permission,
    scope: { kind: 'org', id: orgId },
  };
}

const noAccess = (what: string) => forbidden(`not a member of this ${what}`);

/** Throw unless the resolved access holds the permission: 403 with no role at all, else the 403 refusal. */
export function requireHeld(
  access: PermissionFacts,
  permission: ProjectPermission,
  act?: string,
): void {
  if (access.role === null && access.grants.length === 0) {
    // a non-member holds nothing here, so the refusal names what the call needed and on which project
    throw forbidden(
      `not a member of this project: ${act ? `${act} needs` : 'this needs'} ${permission} on project ${access.projectId}, which only a member of it holds`,
    );
  }
  const refusal = permissionRefusal(access, permission, act);
  if (refusal) throw new RefusalError([refusal], refusal.code);
}

/** Resolve the actor's access to the resource's project (404 when it does not exist) and require the permission. */
export async function requireCan(
  actor: PermissionActor,
  permission: ProjectPermission,
  resource: ProjectResource,
  act?: string,
): Promise<ProjectAccess> {
  const access = await loadProjectAccess(resource.projectId, actor.userId);
  requireHeld(access, permission, act);
  return access;
}

export function requireOrgHeld(
  orgId: string,
  role: OrgMemberRole | null,
  permission: OrgPermission,
): asserts role is OrgMemberRole {
  if (role === null) throw noAccess('organization');
  if (!holdsOrg(role, permission)) {
    const refusal = orgRefusal(orgId, role, permission);
    throw new RefusalError([refusal], refusal.code);
  }
}

/**
 * Require the permission on the org. Only the caller's own org membership is read: an org the caller
 * is not in, or one that does not exist, is the same 403.
 */
export async function requireOrgCan(
  actor: PermissionActor,
  permission: OrgPermission,
  resource: OrgResource,
): Promise<{ orgId: string; role: OrgMemberRole }> {
  const role = await loadOrgRole(resource.id, actor.userId);
  requireOrgHeld(resource.id, role, permission);
  return { orgId: resource.id, role };
}

/** The question itself, for a caller that only needs the answer. */
export async function can(
  actor: PermissionActor,
  permission: ProjectPermission,
  resource: ProjectResource,
): Promise<boolean>;
export async function can(
  actor: PermissionActor,
  permission: OrgPermission,
  resource: OrgResource,
): Promise<boolean>;
export async function can(
  actor: PermissionActor,
  permission: Permission,
  resource: ProjectResource | OrgResource,
): Promise<boolean> {
  if (!('projectId' in resource)) {
    return holdsOrg(await loadOrgRole(resource.id, actor.userId), permission as OrgPermission);
  }
  const access = await effectiveProjectRole(actor.userId, resource.projectId);
  return access ? holds(access, permission as ProjectPermission) : false;
}

/**
 * Who holds the permission on each project: a member whose role holds it or whose grant names it,
 * and, for a permission the admin role holds, every owner and admin of the project's org. The
 * people a notice or an approver list names, so no token is read. Every id asked for is a key.
 */
export async function holdersOf(
  permission: ProjectPermission,
  projectIds: readonly string[],
): Promise<Map<string, string[]>> {
  const ids = [...new Set(projectIds)];
  const out = new Map<string, Set<string>>(ids.map((id) => [id, new Set<string>()]));
  if (ids.length === 0) return new Map();
  const memberRoles = rolesHolding(permission);
  const [members, orgAdmins] = await Promise.all([
    db
      .select({ projectId: projectMembers.projectId, userId: projectMembers.userId })
      .from(projectMembers)
      .where(
        and(
          inArray(projectMembers.projectId, ids),
          or(
            ...(memberRoles.length > 0 ? [inArray(projectMembers.role, memberRoles)] : []),
            sql`${permission} = ANY(${projectMembers.grants})`,
          ),
        ),
      ),
    ROLE_PERMISSIONS.admin.includes(permission) ? orgAdminsOf(ids) : Promise.resolve([]),
  ]);
  for (const row of [...members, ...orgAdmins]) out.get(row.projectId)?.add(row.userId);
  return new Map([...out].map(([id, people]) => [id, [...people]]));
}

/**
 * Who holds each project permission on one project, read in one pass: its members and its org's
 * owners and admins once, each permission decided as `holdersOf` decides it.
 */
export async function holdersOfEach(
  projectId: string,
): Promise<Record<ProjectPermission, string[]>> {
  // every project's asks before the quiet point are one read each (ISS-1070 r6)
  const [members, orgAdmins] = await Promise.all([
    rowsPerProject(
      'projectMembers',
      projectId,
      (ids) =>
        db
          .select({
            projectId: projectMembers.projectId,
            userId: projectMembers.userId,
            role: projectMembers.role,
            grants: projectMembers.grants,
          })
          .from(projectMembers)
          .where(inArray(projectMembers.projectId, [...ids])),
      (m) => m.projectId,
    ),
    orgAdminsOf([projectId]),
  ]);
  return Object.fromEntries(
    PROJECT_PERMISSIONS.map((permission) => {
      const roles = rolesHolding(permission);
      const held = members
        .filter((m) => roles.includes(m.role) || m.grants.includes(permission))
        .map((m) => m.userId);
      const admins = ROLE_PERMISSIONS.admin.includes(permission)
        ? orgAdmins.map((a) => a.userId)
        : [];
      return [permission, [...new Set([...held, ...admins])]];
    }),
  ) as Record<ProjectPermission, string[]>;
}

/** The owners and admins of each project's org, one row per project and person. */
function orgAdminsOf(
  projectIds: readonly string[],
): Promise<Array<{ projectId: string; userId: string }>> {
  return rowsPerId('orgAdmins', projectIds, orgAdminsRead, (a) => a.projectId);
}

async function orgAdminsRead(
  projectIds: readonly string[],
): Promise<Array<{ projectId: string; userId: string }>> {
  if (projectIds.length === 0) return [];
  const orgOf = permissionsPort('projectOrgIdSql')(sql`asked.id`);
  const rows = rowsOf<{ project_id: string; user_id: string }>(
    await db.execute(sql`
      SELECT asked.id AS project_id, ${organizationMembers.userId} AS user_id
      FROM unnest(${uuidArray(projectIds)}) AS asked(id)
      JOIN ${organizationMembers} ON ${organizationMembers.orgId} = ${orgOf}
      WHERE ${organizationMembers.role} IN ('owner', 'admin')
    `),
  );
  return rows.map((r) => ({ projectId: r.project_id, userId: r.user_id }));
}

/**
 * The same question asked of every row of a list at once: a predicate over the rows' project
 * column, true where the actor holds the permission on that project and the request's token
 * admits it. `and(...)` it into the list's WHERE in place of joining `project_members` by hand.
 */
export function visibleFilter(
  actor: PermissionActor,
  permission: ProjectPermission,
  resource: { type: string; projectId: SQLWrapper },
): SQL {
  const userId = actor.userId;
  if (!userId || !tokenAdmits(permission)) return sql`false`;
  const memberRoles = rolesHolding(permission);
  const member = exists(
    db
      .select({ one: sql`1` })
      .from(projectMembers)
      .where(
        and(
          sql`${projectMembers.projectId} = ${resource.projectId}`,
          sql`${projectMembers.userId} = ${userId}`,
          or(
            ...(memberRoles.length > 0 ? [inArray(projectMembers.role, memberRoles)] : []),
            sql`${permission} = ANY(${projectMembers.grants})`,
          ),
        ),
      ),
  );
  const projectOrg = permissionsPort('projectOrgIdSql');
  const orgAdmin = ROLE_PERMISSIONS.admin.includes(permission)
    ? exists(
        db
          .select({ one: sql`1` })
          .from(organizationMembers)
          .where(
            and(
              sql`${organizationMembers.orgId} = ${projectOrg(resource.projectId)}`,
              sql`${organizationMembers.userId} = ${userId}`,
              inArray(organizationMembers.role, ['owner', 'admin']),
            ),
          ),
      )
    : undefined;
  const held = orgAdmin ? (or(member, orgAdmin) as SQL) : member;
  const fence = fencedProjectIds();
  if (fence === null) return held;
  if (fence.length === 0) return sql`false`;
  return and(held, sql`${resource.projectId} IN ${[...fence]}`) as SQL;
}

/** The refusal a write answers, reading the actor's access first; null when the permission is held. */
export async function permissionRefusalFor(
  actor: PermissionActor,
  permission: ProjectPermission,
  resource: ProjectResource,
  act?: string,
): Promise<PermissionRefusal | null> {
  return permissionRefusal(
    await permissionFactsOf(actor.userId, resource.projectId),
    permission,
    act,
  );
}

export async function permissionFactsOf(
  userId: string | null | undefined,
  projectId: string,
): Promise<PermissionFacts> {
  const access = await effectiveProjectRole(userId, projectId);
  return { projectId, role: access?.role ?? null, grants: access?.grants ?? [] };
}
