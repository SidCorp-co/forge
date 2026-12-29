import { and, inArray, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { askAPersonDoor } from '../credentials/pat-remedy.js';
import { currentPatScope, fencedProjectIds } from '../credentials/pat-scope.js';
import { fenceReaches, fenceWhere } from '../credentials/token-fence.js';
import { db, type Tx } from '../db/client.js';
import { idOfParts, memoizedPerId, memoizedRead, onePerId, partsOf } from '../db/read-memo.js';
import {
  type OrgMemberRole,
  organizationMembers,
  type ProjectMemberRole,
  projectMembers,
} from '../db/schema.js';
import { notFound } from '../middleware/route-errors.js';

/**
 * Who the caller is on a project or org: the effective role, the membership's grant and the
 * visibility predicates. Whether that holds a permission is decided only by
 * `permissions/can.ts` (pattern v2 BC-20). The role rule:
 *
 *   effective project role = max( explicit project_members.role,
 *                                 org-derived role )
 *
 * where org owner/admin derive project `admin` on every project of their org
 * and org `member` derives NOTHING (plain org membership grants no project
 * access). `projects.created_by` is audit-only and never consulted.
 *
 * Project roles: admin > member > viewer (viewer is read-only).
 * Org roles:     owner > admin > member.
 */

const PROJECT_ROLE_RANK: Record<ProjectMemberRole, number> = { viewer: 1, member: 2, admin: 3 };

export type ProjectAccess = {
  projectId: string;
  orgId: string;
  /** Effective role (already org-aware). null = no access at all. */
  role: ProjectMemberRole | null;
  /** Caller's role in the project's org. null = not in the org. */
  orgRole: OrgMemberRole | null;
  /** Permissions the membership holds beyond its role, or a role-less account by what minted it. */
  grants: readonly string[];
};

/** Org owner/admin ⇒ implicit project admin; org member ⇒ nothing. */
export function orgDerivedProjectRole(orgRole: OrgMemberRole | null): ProjectMemberRole | null {
  return orgRole === 'owner' || orgRole === 'admin' ? 'admin' : null;
}

export function maxProjectRole(
  a: ProjectMemberRole | null,
  b: ProjectMemberRole | null,
): ProjectMemberRole | null {
  if (a === null) return b;
  if (b === null) return a;
  return PROJECT_ROLE_RANK[a] >= PROJECT_ROLE_RANK[b] ? a : b;
}

/** Where a project sits: its org, or null when the project does not exist. */
type ProjectOrgSource = (projectId: string, executor?: Tx) => Promise<string | null>;

let projectOrgSource: ProjectOrgSource | null = null;

/**
 * The projects domain hands the permission check where a project sits, so the check reads only
 * its own membership tables and never `projects` (ADR 0008 Amendment). The HTTP door provides it
 * at boot.
 */
export function provideProjectOrg(source: ProjectOrgSource): void {
  projectOrgSource = source;
}

export function projectOrgOf(projectId: string, executor?: Tx): Promise<string | null> {
  if (!projectOrgSource) {
    throw new Error(
      'permission check: no project org source was provided, so where a project sits cannot be read; the process entry calls provideProjectOrg(findProjectOrgId) from projects/service.ts before it serves',
    );
  }
  return projectOrgSource(projectId, executor);
}

/**
 * The permissions an agent account holds on a project by the record that minted it, with no role
 * there: a support room's account holds `boxes.drive` on its room's project (ISS-1394). Read only for
 * a caller with no membership and no org role, so a member's check never pays for it.
 */
type AccountGrantsSource = (userId: string, projectId: string) => Promise<readonly string[]>;

let accountGrantsSource: AccountGrantsSource | null = null;

/** The domain that mints such an account says what it holds; unprovided, it holds nothing. */
export function provideAccountGrants(source: AccountGrantsSource): void {
  accountGrantsSource = source;
}

/** Every project a user can see, read by the projects domain over `visibleProjectsWhere`. */
type VisibleProjectsSource = (userId: string, fence: readonly string[] | null) => Promise<string[]>;

let visibleProjectsSource: VisibleProjectsSource | null = null;

/** The projects domain answers which projects a user sees; the HTTP door provides it at boot. */
export function provideVisibleProjects(source: VisibleProjectsSource): void {
  visibleProjectsSource = source;
}

/**
 * A person reading beyond the one project a call was checked on, with the projects the credential
 * they came on is fenced to (null where it is not fenced). Carried by value because an in-process
 * Assistant tool runs outside any request's token scope, where `fencedProjectIds()` reads nothing.
 */
export interface ProjectReader {
  readonly userId: string;
  readonly fence: readonly string[] | null;
}

/** The reader a REST request is: its user, fenced by the token it arrived on. */
export function requestReader(userId: string): ProjectReader {
  return { userId, fence: fencedProjectIds() };
}

/**
 * Non-throwing resolver — the single read behind every gate. Returns null
 * when the project does not exist.
 *
 * `userId` may be absent: `requireUserOrDevice()` leaves it unset for device
 * principals, which must fail CLOSED (role null → 403 at the assert), not
 * crash — postgres-js throws UNDEFINED_VALUE on an undefined bind param.
 */
export async function effectiveProjectRole(
  userId: string | null | undefined,
  projectId: string,
): Promise<ProjectAccess | null> {
  if (!fenceReaches(fencedProjectIds(), projectId)) return null;
  return memoizedRead(`projectAccess:${userId ?? ''}:${projectId}`, () =>
    readProjectRole(userId, projectId),
  );
}

/**
 * Several people's access to one project, their memberships and org roles each read once for all of
 * them: a read made as each person in turn (the owner waits, `support/wait-reminder-waits.ts`) asks each
 * person's access after this and is answered from what it read (`db/read-memo-sets.ts`).
 */
export async function effectiveProjectRoles(
  userIds: readonly string[],
  projectId: string,
): Promise<Map<string, ProjectAccess | null>> {
  const people = [...new Set(userIds)];
  if (people.length > 1 && fenceReaches(fencedProjectIds(), projectId)) {
    const orgId = await projectOrgOf(projectId);
    if (orgId !== null) {
      await Promise.all([
        memoizedPerId(
          'projectMember',
          people.map((u) => idOfParts(projectId, u)),
          membersOf,
        ),
        memoizedPerId(
          'orgRole',
          people.map((u) => idOfParts(orgId, u)),
          orgRolesOf,
        ),
      ]);
    }
  }
  return new Map(
    await Promise.all(
      people.map(async (u) => [u, await effectiveProjectRole(u, projectId)] as const),
    ),
  );
}

async function readProjectRole(
  userId: string | null | undefined,
  projectId: string,
): Promise<ProjectAccess | null> {
  const orgId = await projectOrgOf(projectId);
  if (orgId === null) return null;
  if (!userId) return { projectId, orgId, role: null, orgRole: null, grants: [] };
  // a person read across their projects asks each once, all of them in one read (ISS-1070 r6)
  const [member, orgRole] = await Promise.all([
    onePerId('projectMember', idOfParts(projectId, userId), membersOf),
    loadOrgRole(orgId, userId),
  ]);
  const role = maxProjectRole(member?.role ?? null, orgDerivedProjectRole(orgRole));
  // a role-less account's grants come from what minted it; it reads and sees nothing by them
  const grants =
    member?.grants ??
    (role === null && accountGrantsSource ? await accountGrantsSource(userId, projectId) : []);
  return { projectId, orgId, role, orgRole, grants };
}

/** Throwing variant for REST routes: 404 on missing project. */
export async function loadProjectAccess(
  projectId: string,
  userId: string | null | undefined,
  notFoundMessage = 'project not found',
): Promise<ProjectAccess> {
  const access = await effectiveProjectRole(userId, projectId);
  if (!access) throw notFound(notFoundMessage);
  return access;
}

export async function loadOrgRole(
  orgId: string,
  userId: string | null | undefined,
): Promise<OrgMemberRole | null> {
  if (!userId) return null;
  const role = await onePerId('orgRole', idOfParts(orgId, userId), orgRolesOf);
  return role ?? null;
}

/** Each person's role in each org, by `idOfParts(org, user)`. */
async function orgRolesOf(keys: readonly string[]) {
  const pairs = keys.map(partsOf);
  const rows = await db
    .select({
      orgId: organizationMembers.orgId,
      userId: organizationMembers.userId,
      role: organizationMembers.role,
    })
    .from(organizationMembers)
    .where(
      and(
        inArray(organizationMembers.orgId, [...new Set(pairs.map(([o]) => o as string))]),
        inArray(organizationMembers.userId, [...new Set(pairs.map(([, u]) => u as string))]),
      ),
    );
  return new Map(rows.map((r) => [idOfParts(r.orgId, r.userId), r.role]));
}

/** Each person's membership of each project, by `idOfParts(project, user)`. */
async function membersOf(keys: readonly string[]) {
  const pairs = keys.map(partsOf);
  const rows = await db
    .select({
      projectId: projectMembers.projectId,
      userId: projectMembers.userId,
      role: projectMembers.role,
      grants: projectMembers.grants,
    })
    .from(projectMembers)
    .where(
      and(
        inArray(projectMembers.projectId, [...new Set(pairs.map(([p]) => p as string))]),
        inArray(projectMembers.userId, [...new Set(pairs.map(([, u]) => u as string))]),
      ),
    );
  return new Map(
    rows.map((r) => [idOfParts(r.projectId, r.userId), { role: r.role, grants: r.grants }]),
  );
}

/**
 * The "this user can see this project" predicate, plus the PAT fence over `projectId` (the
 * query's project id column), for a query that has already left-joined `projectMembers` and
 * `organizationMembers` on the caller. `and(...)` the result into the WHERE.
 */
export function visibleProjectsWhere(
  projectId: SQLWrapper,
  passedFence?: readonly string[] | null,
): SQL[] {
  const conditions: SQL[] = [
    sql`(${projectMembers.userId} IS NOT NULL OR ${organizationMembers.role} IN ('owner', 'admin'))`,
  ];
  const fence = passedFence === undefined ? fencedProjectIds() : passedFence;
  const fenced = fenceWhere(projectId, fence);
  if (fenced) conditions.push(fenced);
  return conditions;
}

/**
 * The PAT fence for work that belongs to no one project: a token fenced to
 * projects is refused, and only a request carrying its owner's whole reach
 * may go on.
 */
export function assertUnfenced(what: string): void {
  if (fencedProjectIds() === null) return;
  throw new HTTPException(403, {
    message:
      `${what} reaches beyond the projects this token is fenced to, so a fenced token may not ` +
      `do it. A person signed in to Forge does it: ${askAPersonDoor(currentPatScope()?.grant)}.`,
    cause: { code: 'PAT_ACCOUNT_ROUTE', details: { action: what } },
  });
}

export async function loadVisibleProjectIds(userId: string | null | undefined): Promise<string[]> {
  if (!userId) return [];
  if (!visibleProjectsSource) {
    throw new Error(
      'project visibility: no visible-projects source was provided, so which projects a user sees cannot be read; the process entry calls provideVisibleProjects(findVisibleProjectIds) from projects/service.ts before it serves',
    );
  }
  return visibleProjectsSource(userId, fencedProjectIds());
}
