import { and, eq, inArray, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { organizationMembers, projectMembers, projects, users } from '../db/schema.js';
import { chatNamesOfProject } from './chat-names-port.js';
import type { DrizzleTx } from './dependency-executor.js';

type Person = { userId: string; name: string | null; email: string; kind: string };

const unaccented = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\u0111/g, 'd')
    .replace(/\u0110/g, 'D');

// ISS-2283 c110, c136: "waits on chuongld" names by handle an org owner who is neither member nor creator.
export function namesGoneBy(p: {
  name: string | null;
  email: string;
  handle?: string | null;
}): string[] {
  const name = p.name?.trim() ?? '';
  const plain = unaccented(name);
  const words = plain.split(/\s+/).filter((w) => /^\p{L}{3,}$/u.test(w));
  const mailbox = p.email.split('@')[0] ?? '';
  const handle = p.handle?.trim() ?? '';
  return [...new Set([name, plain, mailbox, handle, words[0] ?? '', words.at(-1) ?? ''])].filter(
    (n) => n.length >= 3,
  );
}

export async function projectCallNamesOf(
  projectId: string,
  exec: DrizzleTx | typeof db = db,
): Promise<{ people: string[]; agents: string[] }> {
  const person = {
    userId: users.id,
    name: users.displayName,
    email: users.email,
    kind: users.kind,
  };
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
  const known = [...members, ...owner].map((p) => p.userId);
  const org = await exec
    .select({ ...person, role: organizationMembers.role, handle: organizationMembers.handle })
    .from(organizationMembers)
    .innerJoin(projects, eq(projects.orgId, organizationMembers.orgId))
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(
      and(
        eq(projects.id, projectId),
        or(
          inArray(organizationMembers.role, ['owner', 'admin']),
          ...(known.length > 0 ? [inArray(organizationMembers.userId, known)] : []),
        ),
      ),
    );
  const byId = new Map<string, Person & { handle?: string | null }>(
    [...members, ...owner, ...org].map((p) => [p.userId, p]),
  );
  const everyone = [...byId.values()];
  // c138: "waits on digital" names a chat member of the project's bound room, no Forge account of it
  const chat = await chatNamesOfProject(projectId);
  return {
    people: [
      ...new Set([
        ...everyone.filter((p) => p.kind !== 'agent').flatMap(namesGoneBy),
        ...chat.people.filter((n) => n.length >= 3),
      ]),
    ],
    agents: [
      ...everyone
        .filter((p) => p.kind === 'agent')
        .map((p) => p.name?.trim() || (p.email.split('@')[0] ?? '')),
      ...chat.bots,
    ],
  };
}
