// A placed message is owed to the projects the receiver placed it on (ISS-2193, ISS-2227), not only those it was voiced to.

import { type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';

/**
 * SQL over the unaliased `support_actions`: the row's conversation holds an open point of `projectId`, read from that
 * project's points by their index. A message is placed only on its own conversation's points
 * (`conversations/tree-service.ts:nodeIn`), so this holds every row placed there; `placedOn` decides which are.
 */
export const mayBePlacedOn = (projectId: string): SQL =>
  sql`${supportActions.conversationId} IN (SELECT cn.conversation_id FROM conversation_nodes cn
    WHERE cn.project_id = ${projectId}::uuid AND cn.state NOT IN ('closed', 'dropped'))`;

export interface PlacedPoint {
  project: string | null;
  kind: string;
  state: string;
  placedAt: Date;
}

const OPEN = (p: PlacedPoint) => p.state !== 'closed' && p.state !== 'dropped';

/** Placed on an open point of `projectId`. */
export const placedOn = (points: readonly PlacedPoint[], projectId: string): boolean =>
  points.some((p) => OPEN(p) && p.project === projectId);

/** Placed on an open point of any project. */
export const placedAnywhere = (points: readonly PlacedPoint[]): boolean =>
  points.some((p) => OPEN(p) && p.project !== null);

export const pointsKey = (r: { conversationId: string | null; externalId: string | null }) =>
  `${r.conversationId}\u0000${r.externalId}`;

/**
 * Every point the user messages of `rows` were placed on, closed ones too, keyed by `pointsKey`: one read by the
 * messages themselves (ISS-2304 r22), where a placement test inside a scan hashed the placements of every project.
 */
export async function placedPointsOf(
  rows: readonly { conversationId: string | null; externalId: string | null }[],
): Promise<Map<string, PlacedPoint[]>> {
  const out = new Map<string, PlacedPoint[]>();
  const at = rows.filter((r) => r.conversationId && r.externalId);
  if (at.length === 0) return out;
  const pairs = sql.join(
    [...new Set(at.map(pointsKey))].map((k) => {
      const [conversation, external] = k.split('\u0000');
      return sql`(${conversation}::uuid, ${external}::text)`;
    }),
    sql`, `,
  );
  const found = (await db.execute(sql`
    SELECT cm.conversation_id AS "conversationId", cm.external_id AS "externalId",
           cn.project_id AS project, cn.kind, cn.state, cp.created_at AS "placedAt"
      FROM conversation_messages cm
      JOIN conversation_placements cp ON cp.message_id = cm.id
      JOIN conversation_nodes cn ON cn.id = cp.node_id
     WHERE cm.role = 'user' AND (cm.conversation_id, cm.external_id) IN (${pairs})`)) as unknown as {
    conversationId: string;
    externalId: string;
    project: string | null;
    kind: string;
    state: string;
    placedAt: Date | string;
  }[];
  for (const f of found) {
    const key = pointsKey(f);
    const point = {
      project: f.project,
      kind: f.kind,
      state: f.state,
      placedAt: f.placedAt instanceof Date ? f.placedAt : new Date(f.placedAt),
    };
    out.set(key, [...(out.get(key) ?? []), point]);
  }
  return out;
}

/** `placedProjectsOf` read over points already held: the projects of each row's open points. */
export function placedProjectsFrom(
  rows: readonly { id: string; conversationId: string | null; externalId: string | null }[],
  points: ReadonlyMap<string, readonly PlacedPoint[]>,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const projects = [
      ...new Set(
        (points.get(pointsKey(r)) ?? []).flatMap((p) => (OPEN(p) && p.project ? [p.project] : [])),
      ),
    ];
    if (projects.length > 0) out.set(r.id, projects);
  }
  return out;
}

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
  rows: {
    id: string;
    rid: string;
    thread: string;
    actorKind: string;
    projects: unknown;
    conversationId?: string | null;
    externalId?: string | null;
  }[],
  forProject: string,
  ownThreads: readonly { rid: string; thread: string }[],
  points?: ReadonlyMap<string, readonly PlacedPoint[]>,
): Promise<void> {
  const persons = rows.filter((r) => r.actorKind !== 'core');
  const placed = points
    ? placedProjectsFrom(
        persons.map((r) => ({
          id: r.id,
          conversationId: r.conversationId ?? null,
          externalId: r.externalId ?? null,
        })),
        points,
      )
    : await placedProjectsOf(persons);
  for (const r of [...rows]) {
    const on = placed.get(r.id);
    if (!on || on.length === 0) continue;
    r.projects = on;
    const own = ownThreads.some((t) => t.rid === r.rid && t.thread === r.thread);
    if (!on.includes(forProject) && !own) rows.splice(rows.indexOf(r), 1);
  }
}
