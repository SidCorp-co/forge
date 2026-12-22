// The members of a project other than its owner, by name (ISS-1936, L-364): a park's words that name
// one of them name a person who is not the owner, so the wait is that person's and no owner is asked.
// A fallback reading only; a stated party or a named `askedOf` outranks it (`park-owed.ts`).

import { and, eq, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projectMembers, projects, users } from '../db/schema.js';
import type { DrizzleTx } from './dependency-executor.js';

export async function projectMembersOf(
  projectId: string,
  exec: DrizzleTx | typeof db = db,
): Promise<{ userId: string; name: string }[]> {
  const rows = await exec
    .select({ userId: users.id, name: users.displayName, email: users.email })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(
      and(eq(projectMembers.projectId, projectId), ne(projectMembers.userId, projects.createdBy)),
    );
  // an account with no display name is named by its email's local part, as the chat names it
  return rows
    .map((r) => ({ userId: r.userId, name: r.name?.trim() || (r.email.split('@')[0] ?? '') }))
    .filter((m) => m.name.length >= 3);
}

/** The project's owner, the account it was created by, as a member a park can be asked of; null where it has none. */
export async function projectOwnerOf(
  projectId: string,
  exec: DrizzleTx | typeof db = db,
): Promise<{ userId: string; name: string } | null> {
  const [row] = await exec
    .select({ userId: users.id, name: users.displayName, email: users.email })
    .from(projects)
    .innerJoin(users, eq(users.id, projects.createdBy))
    .where(eq(projects.id, projectId))
    .limit(1);
  return row ? { userId: row.userId, name: row.name?.trim() || row.email } : null;
}

export async function projectPeopleOf(
  projectId: string,
  exec: DrizzleTx | typeof db = db,
): Promise<string[]> {
  return (await projectMembersOf(projectId, exec)).map((m) => m.name);
}

/** The name a person goes by here (display name, else the part of their address before the `@`). */
export async function personNameOf(userId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ name: users.displayName, email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ? row.name?.trim() || row.email.split('@')[0] : undefined;
}
