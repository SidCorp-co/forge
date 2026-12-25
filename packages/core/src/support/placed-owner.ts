// A placed message is owed to the projects the receiver placed it on (ISS-2193, ISS-2227), not only those it was voiced to.

import { type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';

const OPEN_PLACEMENT = sql`FROM conversation_placements cp
  JOIN conversation_messages cm ON cm.id = cp.message_id AND cm.role = 'user'
  JOIN conversation_nodes cn ON cn.id = cp.node_id AND cn.state NOT IN ('closed', 'dropped')
 WHERE cm.conversation_id = ${supportActions.conversationId}
   AND cm.external_id = ${supportActions.externalId}`;

export const placedTreeOn = (projectId: string): SQL =>
  sql`EXISTS (SELECT 1 ${OPEN_PLACEMENT} AND cn.project_id = ${projectId}::uuid)`;

export const placedTreeAny: SQL = sql`EXISTS (SELECT 1 ${OPEN_PLACEMENT} AND cn.project_id IS NOT NULL)`;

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
