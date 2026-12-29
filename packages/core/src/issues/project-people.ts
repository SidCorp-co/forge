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
): Promise<{ userId: string; name: string; kind: string }[]> {
  const rows = await exec
    .select({
      userId: users.id,
      name: users.displayName,
      email: users.email,
      kind: users.kind,
    })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(
      and(eq(projectMembers.projectId, projectId), ne(projectMembers.userId, projects.createdBy)),
    );
  // an account with no display name is named by its email's local part, as the chat names it
  return rows
    .map(({ email, name, ...r }) => ({ ...r, name: name?.trim() || (email.split('@')[0] ?? '') }))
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

/**
 * Every name a person goes by in a decision's words (ISS-2283 c110): the display name and it written
 * without accents, the email's local part as the room and chat call them ("chuongld"), and the first
 * and last word of the display name as a short name. ISS-2321's "Waits on chuongld" named the owner,
 * whose account carries a display name, and the brief listed it as naming nobody.
 */
export function namesGoneBy(p: { name: string | null; email: string }): string[] {
  const name = p.name?.trim() ?? '';
  const plainName = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\u0111/g, 'd')
    .replace(/\u0110/g, 'D');
  const words = plainName.split(/\s+/).filter((w) => /^\p{L}{3,}$/u.test(w));
  const handle = p.email.split('@')[0] ?? '';
  return [...new Set([name, plainName, handle, words[0] ?? '', words.at(-1) ?? ''])].filter(
    (n) => n.length >= 3,
  );
}

/** The names a decision may call a project's people by (owner included), and its agents' names apart. */
export async function projectCallNamesOf(
  projectId: string,
  exec: DrizzleTx | typeof db = db,
): Promise<{ people: string[]; agents: string[] }> {
  const rows = await exec
    .select({ name: users.displayName, email: users.email, kind: users.kind })
    .from(projects)
    .innerJoin(projectMembers, eq(projectMembers.projectId, projects.id))
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(eq(projects.id, projectId));
  const [owner] = await exec
    .select({ name: users.displayName, email: users.email, kind: users.kind })
    .from(projects)
    .innerJoin(users, eq(users.id, projects.createdBy))
    .where(eq(projects.id, projectId))
    .limit(1);
  const all = owner ? [...rows, owner] : rows;
  return {
    people: [...new Set(all.filter((r) => r.kind !== 'agent').flatMap(namesGoneBy))],
    agents: all.filter((r) => r.kind === 'agent').map((r) => r.name?.trim() || (r.email.split('@')[0] ?? '')),
  };
}

export async function projectPeopleOf(
  projectId: string,
  exec: DrizzleTx | typeof db = db,
): Promise<string[]> {
  return (await projectMembersOf(projectId, exec)).map((m) => m.name);
}
