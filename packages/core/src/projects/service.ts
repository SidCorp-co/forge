/**
 * Project lookups both transports share.
 *
 * Slug→id resolution is shared by `projects/project-scope.ts` (behind
 * `X-Forge-Project-Slug`). The routes that select extra columns
 * (`integration-door/webhook-inbound-routes.ts`, `agent-sessions/lifecycle-routes.ts`) are
 * genuinely different queries and keep their own.
 */

import type { ProjectPermission } from '@forge/contracts/permissions';
import { and, eq, inArray, isNull, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { withKernelMarker } from '../db/kernel-marker.js';
import { onePerProject } from '../db/read-memo.js';
import {
  type OrgMemberRole,
  organizationMembers,
  type ProjectMemberRole,
  projectInvitations,
  projectMembers,
  projects,
} from '../db/schema.js';
import { visibleProjectsWhere } from '../lib/authz.js';
import { isUniqueViolation, uniqueViolationConstraint } from '../lib/db-errors.js';
import { type InvitationKey, invitationDigest } from '../lib/invitation.js';
import {
  addProjectMembers,
  lockProjectMemberGrants,
  regrantAgentCredentials,
  removeProjectMember,
  updateProjectMember,
} from '../permissions/index.js';
import { seedProjectPolicy } from '../project-config/index.js';
import { applyIssuePrefixPatch } from './issue-prefix-patch.js';
import { projectsPorts } from './ports.js';
import { PATCHED_PROJECT } from './projections.js';
import { refuse } from './refuse.js';

/** The project's id, or `null` when no project carries that slug. */
export async function findProjectIdBySlug(slug: string): Promise<string | null> {
  const [row] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.slug, slug))
    .limit(1);
  return row?.id ?? null;
}

/** The org a project belongs to, or `null` when the project is gone. */
export async function findProjectOrgId(
  projectId: string,
  executor: Tx = db,
): Promise<string | null> {
  if (executor === db) {
    // every project's asks before the quiet point are one read (ISS-1070 r6)
    return (await onePerProject('projectOrg', projectId, findProjectOrgIds)) ?? null;
  }
  const [row] = await executor
    .select({ orgId: projects.orgId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return row?.orgId ?? null;
}

/** The org of each of these projects that exists, keyed by project id. */
export async function findProjectOrgIds(
  projectIds: readonly string[],
): Promise<Map<string, string>> {
  const ids = [...new Set(projectIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: projects.id, orgId: projects.orgId })
    .from(projects)
    .where(inArray(projects.id, ids));
  return new Map(rows.map((r) => [r.id, r.orgId]));
}

/** The slug of each of these projects that exists, keyed by project id. */
export async function findProjectSlugs(
  projectIds: readonly string[],
): Promise<Map<string, string>> {
  const ids = [...new Set(projectIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: projects.id, slug: projects.slug })
    .from(projects)
    .where(inArray(projects.id, ids));
  return new Map(rows.map((r) => [r.id, r.slug]));
}

/** A project's org as a scalar SQL subquery over a project id expression; null when it is gone. */
export function projectOrgIdSql(projectId: SQLWrapper): SQL {
  return sql`(SELECT ${projects.orgId} FROM ${projects} WHERE ${projects.id} = ${projectId})`;
}

type NewProject = {
  slug: string;
  name: string;
  orgId: string;
  createdBy: string;
};

export async function createProject(input: NewProject) {
  const unaddressable = projectsPorts().unaddressableSlug(input.slug);
  if (unaddressable) {
    throw refuse(
      'PROJECT_SLUG_RESERVED',
      `the slug \`${input.slug}\` is reserved: ${unaddressable}; pick another`,
      '/slug',
    );
  }
  try {
    return await db.transaction(async (tx) => {
      const [project] = await tx
        .insert(projects)
        .values({
          slug: input.slug,
          name: input.name,
          orgId: input.orgId,
          createdBy: input.createdBy,
        })
        .returning({
          id: projects.id,
          slug: projects.slug,
          name: projects.name,
          orgId: projects.orgId,
          createdBy: projects.createdBy,
          createdAt: projects.createdAt,
        });
      if (!project) throw new Error('projects: insert returned no row');

      await addProjectMembers(tx, [
        { userId: input.createdBy, projectId: project.id, role: 'admin' },
      ]);
      await seedProjectPolicy(tx, project.id, input.createdBy);
      return project;
    });
  } catch (err) {
    if (isUniqueViolation(err) && uniqueViolationConstraint(err) === 'projects_slug_unique') {
      throw refuse(
        'SLUG_TAKEN',
        `the slug \`${input.slug}\` is already in use; pick another`,
        '/slug',
      );
    }
    throw err;
  }
}

const projectListColumns = {
  id: projects.id,
  slug: projects.slug,
  name: projects.name,
  orgId: projects.orgId,
} as const;

/** One visible project, with the two membership rows the visibility join already reads. */
export type VisibleProjectWithRole = {
  id: string;
  slug: string;
  name: string;
  orgId: string;
  memberRole: ProjectMemberRole | null;
  orgRole: OrgMemberRole | null;
  /** The membership's grant beyond its role; empty where the caller is not a member. */
  grants: string[] | null;
};

/**
 * The caller's live visible projects, with their roles: an archived one waits on nobody, so the attention
 * and home reads that start here count nothing of it (ISS-1216).
 */
export async function listVisibleProjectsWithRole(
  userId: string | null | undefined,
): Promise<VisibleProjectWithRole[]> {
  if (!userId) return [];
  return db
    .select({
      ...projectListColumns,
      memberRole: projectMembers.role,
      orgRole: organizationMembers.role,
      grants: projectMembers.grants,
    })
    .from(projects)
    .leftJoin(
      projectMembers,
      and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, userId)),
    )
    .leftJoin(
      organizationMembers,
      and(eq(organizationMembers.orgId, projects.orgId), eq(organizationMembers.userId, userId)),
    )
    .where(and(...visibleProjectsWhere(projects.id), isNull(projects.archivedAt)));
}

/** The ids of every project `userId` can see, under the request's PAT fence. */
export async function findVisibleProjectIds(
  userId: string,
  fence: readonly string[] | null,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ id: projects.id })
    .from(projects)
    .leftJoin(
      projectMembers,
      and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, userId)),
    )
    .leftJoin(
      organizationMembers,
      and(eq(organizationMembers.orgId, projects.orgId), eq(organizationMembers.userId, userId)),
    )
    .where(and(...visibleProjectsWhere(projects.id, fence)));
  return rows.map((r) => r.id);
}

/** The slug and name the project document declares, projected onto the row; false when no row. */
export async function projectDocumentNames(
  tx: Tx,
  projectId: string,
  names: { slug: string; name: string },
): Promise<boolean> {
  const projected = await tx
    .update(projects)
    .set({ slug: names.slug, name: names.name })
    .where(eq(projects.id, projectId))
    .returning({ id: projects.id });
  return projected.length > 0;
}

/** Add `userId` to the project; null when they were already a member. */
export async function addProjectMemberIfAbsent(
  projectId: string,
  userId: string,
  role: ProjectMemberRole,
) {
  const [inserted] = await db.transaction((tx) =>
    addProjectMembers(tx, [{ userId, projectId, role }], { ifAbsent: true }),
  );
  return inserted ?? null;
}

/**
 * Change a member's role or grant; null when the membership is gone. An agent's live credentials
 * take the new grant's observer key (`PAT_FULL_NARROWING_PERMISSIONS`) in the same transaction; the
 * rest of the grant they hold through `*`, read from the membership on every check.
 */
export async function changeProjectMember(
  projectId: string,
  userId: string,
  patch: {
    role?: ProjectMemberRole | undefined;
    /** The grant list the member ends with, from the grants held now; it may refuse by name. */
    resolveGrants?: ((held: string[]) => ProjectPermission[]) | undefined;
  },
) {
  return db.transaction(async (tx) => {
    const held = await lockProjectMemberGrants(tx, projectId, userId);
    if (held === null) return null;
    const next = patch.resolveGrants ? [...new Set(patch.resolveGrants(held))] : undefined;
    const row = await updateProjectMember(tx, projectId, userId, {
      role: patch.role,
      grants: next,
    });
    if (!row) return null;
    if (next !== undefined) await regrantAgentCredentials(tx, userId);
    return {
      row,
      added: next ? next.filter((g) => !held.includes(g)) : [],
      removed: next ? held.filter((g) => !next.includes(g as ProjectPermission)) : [],
    };
  });
}

/** Remove a member from the project. */
export async function dropProjectMember(projectId: string, userId: string): Promise<void> {
  await db.transaction((tx) => removeProjectMember(tx, projectId, userId));
}

/** Revoke the pending invitation for `email`; false when there was none. */
export async function revokeProjectInvitation(projectId: string, email: string): Promise<boolean> {
  const deleted = await db
    .delete(projectInvitations)
    .where(
      and(
        eq(projectInvitations.projectId, projectId),
        eq(projectInvitations.email, email),
        isNull(projectInvitations.acceptedAt),
      ),
    )
    .returning({ tokenHash: projectInvitations.tokenHash });
  return deleted.length > 0;
}

/** Dismiss the pending invitation `token` when it was sent to `email`; false when none matched. */
export async function declineProjectInvitation(
  key: InvitationKey,
  email: string,
): Promise<boolean> {
  const [updated] = await db
    .update(projectInvitations)
    .set({ dismissedAt: new Date() })
    .where(
      and(
        eq(projectInvitations.tokenHash, invitationDigest(key)),
        sql`lower(${projectInvitations.email}) = lower(${email})`,
        isNull(projectInvitations.acceptedAt),
      ),
    )
    .returning({ tokenHash: projectInvitations.tokenHash });
  return updated !== undefined;
}

/**
 * The settings patch in one transaction: the issue prefix and a move to another org. Answers the patched project, or null when it is gone.
 */
export async function updateProjectSettings(
  projectId: string,
  userId: string,
  patch: {
    orgId?: string | undefined;
    issuePrefix?: string | null | undefined;
  },
) {
  const [updated] = await db.transaction(async (tx) => {
    if (patch.issuePrefix !== undefined) {
      await applyIssuePrefixPatch(projectId, patch.issuePrefix, userId, tx);
    }
    if (patch.orgId === undefined) {
      return tx.select(PATCHED_PROJECT).from(projects).where(eq(projects.id, projectId)).limit(1);
    }
    return tx
      .update(projects)
      .set({ orgId: patch.orgId })
      .where(eq(projects.id, projectId))
      .returning(PATCHED_PROJECT);
  });
  return updated ?? null;
}

/** Hard-delete the project row. */
export async function deleteProject(projectId: string): Promise<void> {
  await withKernelMarker(db, async (tx) => tx.delete(projects).where(eq(projects.id, projectId)));
}

const ARCHIVE_PROJECTION = {
  id: projects.id,
  slug: projects.slug,
  name: projects.name,
  orgId: projects.orgId,
  createdBy: projects.createdBy,
  archivedAt: projects.archivedAt,
  createdAt: projects.createdAt,
} as const;

/** Archive the project (idempotent: an earlier `archived_at` stands); null when it is gone. */
export async function archiveProject(projectId: string) {
  const [updated] = await db
    .update(projects)
    .set({ archivedAt: sql`coalesce(${projects.archivedAt}, now())` })
    .where(eq(projects.id, projectId))
    .returning(ARCHIVE_PROJECTION);
  return updated ?? null;
}

/** Clear the project's archive; null when it is gone. */
export async function unarchiveProject(projectId: string) {
  const [updated] = await db
    .update(projects)
    .set({ archivedAt: null })
    .where(eq(projects.id, projectId))
    .returning(ARCHIVE_PROJECTION);
  return updated ?? null;
}
