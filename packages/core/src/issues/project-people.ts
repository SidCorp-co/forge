// The members of a project other than its owner, by name (ISS-1936, L-364): a park's words that name
// one of them name a person who is not the owner, so the wait is that person's and no owner is asked.
// A fallback reading only; a stated party or a named `askedOf` outranks it (`park-owed.ts`).

import { and, eq, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projectMembers, projects, users } from '../db/schema.js';
import type { DrizzleTx } from './dependency-executor.js';

export async function projectPeopleOf(
  projectId: string,
  exec: DrizzleTx | typeof db = db,
): Promise<string[]> {
  const rows = await exec
    .select({ name: users.displayName })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(
      and(eq(projectMembers.projectId, projectId), ne(projectMembers.userId, projects.createdBy)),
    );
  return rows.map((r) => r.name?.trim() ?? '').filter((n) => n.length >= 3);
}
