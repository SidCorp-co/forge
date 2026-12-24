// Whose a placed message is, read from the receiver's own placement (ISS-2193, ISS-2227): the points it was placed on
// carry the project that owes it, and that is the owed read's truth. `output.voiced.projects` is only what a message was
// voiced to on arrival; a placement made after it (or on a project the room did not voice) is no less the receiver's.

import { type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';

const OPEN_PLACEMENT = sql`FROM conversation_placements cp
  JOIN conversation_messages cm ON cm.id = cp.message_id AND cm.role = 'user'
  JOIN conversation_nodes cn ON cn.id = cp.node_id AND cn.state NOT IN ('closed', 'dropped')
 WHERE cm.conversation_id = ${supportActions.conversationId}
   AND cm.external_id = ${supportActions.externalId}`;

/** SQL over the unaliased `support_actions`: the message was placed on an open point of `projectId`. */
export const placedTreeOn = (projectId: string): SQL =>
  sql`EXISTS (SELECT 1 ${OPEN_PLACEMENT} AND cn.project_id = ${projectId}::uuid)`;

/** SQL over the unaliased `support_actions`: the message was placed on an open point that names a project. */
export const placedTreeAny: SQL = sql`EXISTS (SELECT 1 ${OPEN_PLACEMENT} AND cn.project_id IS NOT NULL)`;

/** The projects each message (by row id) was placed on, open points only; a message placed on none is absent. */
export async function placedProjectsOf(
  messages: readonly { id: string }[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (messages.length === 0) return out;
  const found = (await db.execute(sql`
    SELECT DISTINCT a.id, cn.project_id AS project
      FROM support_actions a
      JOIN conversation_messages cm ON cm.conversation_id = a.conversation_id AND cm.external_id = a.external_id AND cm.role = 'user'
      JOIN conversation_placements cp ON cp.message_id = cm.id
      JOIN conversation_nodes cn ON cn.id = cp.node_id AND cn.state NOT IN ('closed', 'dropped')
     WHERE a.id IN (${sql.join(
       messages.map((m) => sql`${m.id}::uuid`),
       sql`, `,
     )}) AND cn.project_id IS NOT NULL`)) as unknown as { id: string; project: string }[];
  for (const f of found) out.set(f.id, [...(out.get(f.id) ?? []), f.project]);
  return out;
}

/**
 * Narrows `rows` (the owed read's, in place) to what is owed to `forProject` by the receiver's placement: a message placed on
 * other projects is owed to them, not to one it was only voiced to, unless it sits in one of `ownThreads` (it stays owed
 * there beside the claimer); the rows' projects become the placement's.
 */
export async function keepPlacedOn(
  rows: { id: string; rid: string; thread: string; actorKind: string; projects: unknown }[],
  forProject: string,
  ownThreads: readonly { rid: string; thread: string }[],
): Promise<void> {
  const placed = await placedProjectsOf(rows.filter((r) => r.actorKind !== 'core'));
  for (const r of [...rows]) {
    const on = placed.get(r.id);
    if (!on || on.length === 0) continue;
    r.projects = on;
    const own = ownThreads.some((t) => t.rid === r.rid && t.thread === r.thread);
    if (!on.includes(forProject) && !own) rows.splice(rows.indexOf(r), 1);
  }
}
