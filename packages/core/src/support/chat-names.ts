// The names a project's bound rooms know people by; `bots` is Forge's own bot, `outsideAgents` another team's (ISS-2283 c138, c145).
import { and, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { listBindingsForProject } from '../integrations/index.js';
import { liveConnectionFor, resolveRoomPostAuth } from '../integrations/rocketchat/index.js';
import { writerRoles } from './channel-read.js';
import { boundRidsOf } from './channel-store.js';

const WRITERS_DAYS = 90;

async function ownBotNamesOf(projectId: string): Promise<Set<string>> {
  const connections = new Set(
    (await listBindingsForProject(projectId))
      .map((p) => p.binding)
      .filter((b) => b.provider === 'rocketchat' && b.connectionId)
      .map((b) => b.connectionId as string),
  );
  const names = new Set<string>();
  for (const id of connections) {
    const auth = await resolveRoomPostAuth(id, { projectId, reading: 'chat names' });
    for (const n of [auth?.userId, liveConnectionFor(id)?.username]) {
      if (n?.trim()) names.add(n.trim().toLowerCase());
    }
  }
  return names;
}

export async function chatNamesOfProject(
  projectId: string,
  now: Date = new Date(),
): Promise<{ people: string[]; bots: string[]; outsideAgents: string[] }> {
  const rids = await boundRidsOf(projectId);
  if (rids.length === 0) return { people: [], bots: [], outsideAgents: [] };
  const own = await ownBotNamesOf(projectId);
  const people = new Set<string>();
  const bots = new Set<string>();
  const outside = new Set<string>();
  for (const rid of rids) {
    for (const [name, roles] of await writerRoles(projectId, rid)) {
      if (!(roles.length > 0 && roles.every((r) => r === 'bot'))) people.add(name);
      else (own.has(name) ? bots : outside).add(name);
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
    if (!name || bots.has(name) || outside.has(name)) continue;
    people.add(name);
    const display = shown?.trim() ?? '';
    if (display.length >= 3) people.add(display);
  }
  return { people: [...people], bots: [...bots], outsideAgents: [...outside] };
}
