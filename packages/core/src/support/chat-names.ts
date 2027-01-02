// The names a project's bound rooms know people by, from core's record of them (ISS-2283 c138, FB-1895, FB-1923).
import { and, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { writerRoles } from './channel-read.js';
import { boundRidsOf } from './channel-store.js';

const WRITERS_DAYS = 90;

export async function chatNamesOfProject(
  projectId: string,
  now: Date = new Date(),
): Promise<{ people: string[]; bots: string[] }> {
  const rids = await boundRidsOf(projectId);
  if (rids.length === 0) return { people: [], bots: [] };
  const people = new Set<string>();
  const bots = new Set<string>();
  for (const rid of rids) {
    for (const [name, roles] of await writerRoles(projectId, rid)) {
      (roles.length > 0 && roles.every((r) => r === 'bot') ? bots : people).add(name);
    }
  }
  const heard = await db
    .selectDistinct({
      label: supportActions.actorLabel,
      shown: sql<string | null>`${supportActions.input}->>'displayName'`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.projectId, projectId),
        gte(supportActions.createdAt, new Date(now.getTime() - WRITERS_DAYS * 86_400_000)),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        isNotNull(supportActions.actorLabel),
        sql`(${supportActions.input}->>'bot') IS DISTINCT FROM 'true'`,
        inArray(supportRooms.rid, rids),
      ),
    );
  for (const { label, shown } of heard) {
    const name = label?.trim().toLowerCase() ?? '';
    if (!name || bots.has(name)) continue;
    people.add(name);
    const display = shown?.trim() ?? '';
    if (display.length >= 3) people.add(display);
  }
  return { people: [...people], bots: [...bots] };
}
