import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projectMembers, projects, users } from '../db/schema.js';
import type { DrizzleTx } from './dependency-executor.js';

type Person = { name: string | null; email: string; kind: string };

const unaccented = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\u0111/g, 'd')
    .replace(/\u0110/g, 'D');

// ISS-2283 c110: "Waits on chuongld" named the owner by chat handle, and his display name alone was read.
export function namesGoneBy(p: { name: string | null; email: string }): string[] {
  const name = p.name?.trim() ?? '';
  const plain = unaccented(name);
  const words = plain.split(/\s+/).filter((w) => /^\p{L}{3,}$/u.test(w));
  const handle = p.email.split('@')[0] ?? '';
  return [...new Set([name, plain, handle, words[0] ?? '', words.at(-1) ?? ''])].filter(
    (n) => n.length >= 3,
  );
}

export async function projectCallNamesOf(
  projectId: string,
  exec: DrizzleTx | typeof db = db,
): Promise<{ people: string[]; agents: string[] }> {
  const person = { name: users.displayName, email: users.email, kind: users.kind };
  const members: Person[] = await exec
    .select(person)
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(eq(projectMembers.projectId, projectId));
  const owner: Person[] = await exec
    .select(person)
    .from(projects)
    .innerJoin(users, eq(users.id, projects.createdBy))
    .where(eq(projects.id, projectId))
    .limit(1);
  const all = [...members, ...owner];
  return {
    people: [...new Set(all.filter((p) => p.kind !== 'agent').flatMap(namesGoneBy))],
    agents: all
      .filter((p) => p.kind === 'agent')
      .map((p) => p.name?.trim() || (p.email.split('@')[0] ?? '')),
  };
}
