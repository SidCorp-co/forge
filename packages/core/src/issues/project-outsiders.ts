// The people of a project's organisation who are no member of it nor its owner (ISS-2395 c6).
import { and, eq, ne, notExists, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { organizationMembers, projectMembers, projects, users } from '../db/schema.js';
import type { DrizzleTx } from './dependency-executor.js';

export async function projectOutsidersOf(
  projectId: string,
  exec: DrizzleTx | typeof db = db,
): Promise<{ name: string; handle: string }[]> {
  const rows = await exec
    .select({ name: users.displayName, email: users.email, handle: organizationMembers.handle })
    .from(projects)
    .innerJoin(organizationMembers, eq(organizationMembers.orgId, projects.orgId))
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(
      and(
        eq(projects.id, projectId),
        ne(users.id, projects.createdBy),
        ne(users.kind, 'agent'),
        notExists(
          exec
            .select({ one: sql`1` })
            .from(projectMembers)
            .where(
              and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, users.id)),
            ),
        ),
      ),
    );
  return rows.map((r) => ({
    name: r.name?.trim() || (r.email.split('@')[0] ?? ''),
    handle: r.handle ?? r.email.split('@')[0] ?? '',
  }));
}
