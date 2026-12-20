// Who holds each issue a room reads (ISS-1733): the display name of the issue's assignee, so a room
// agent that is told to read the holder before it takes, assigns or reports an issue can. An
// unassigned issue reads null, never a guess; a person's order stays in the thread, which the agent reads.

import { inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema.js';

/** issue id -> the assignee's name (or email where it has no name); an issue with none is absent. */
export async function assigneesOf(
  rows: ReadonlyArray<{ id: string; assigneeId?: string | null | undefined }>,
): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((r) => (r.assigneeId ? [r.assigneeId] : [])))];
  if (ids.length === 0) return new Map();
  const people = await db
    .select({ id: users.id, name: users.displayName, email: users.email })
    .from(users)
    .where(inArray(users.id, ids));
  const named = new Map(people.map((p) => [p.id, p.name?.trim() || p.email]));
  const out = new Map<string, string>();
  for (const r of rows) {
    const name = r.assigneeId ? named.get(r.assigneeId) : undefined;
    if (name) out.set(r.id, name);
  }
  return out;
}
