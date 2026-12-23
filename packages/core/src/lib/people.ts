import { inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { gatheredPerId } from '../db/read-memo.js';
import { users } from '../db/schema.js';

export interface Person {
  name: string;
  kind: 'human' | 'agent';
}

/** The name a user set, else the part of their address before the `@`; never the whole address. */
export function personLabel(u: { displayName: string | null; email: string }): string {
  return u.displayName?.trim() || (u.email.split('@')[0] ?? u.email);
}

export async function peopleOf(ids: readonly (string | null)[]): Promise<Map<string, Person>> {
  const unique = [...new Set(ids.filter((i): i is string => i !== null))].sort();
  // a person's name is their own: every read's asks before the quiet point are one, in a read of one
  // project too, where the lists of a page name the same few people in no fixed order
  const named = await gatheredPerId('people', unique, async (some) => {
    const rows = await db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        kind: users.kind,
      })
      .from(users)
      .where(inArray(users.id, [...some]));
    return new Map(rows.map((u) => [u.id, { name: personLabel(u), kind: u.kind } as Person]));
  });
  return new Map([...named].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export async function userNames(ids: readonly (string | null)[]): Promise<Map<string, string>> {
  return new Map([...(await peopleOf(ids))].map(([id, p]) => [id, p.name]));
}
