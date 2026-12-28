import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationMessages, conversations } from '../db/schema-conversations.js';
import { ownerForProject } from './owner-of-thread.js';
import {
  assistantRowsByDoor,
  DELIVERED_REPLY,
  type DoorCount,
  type RecordedMessage,
  ROOM_KIND_DEFINITIONS,
  type RoomKindMetrics,
  roomKindMetricsOf,
} from './room-kind-metrics.js';
import { boundRidsOfProject, heldRoomsOfProject } from './rooms.js';

export const ROOM_KIND_DEFAULT_DAYS = 7;

export interface RoomKindRead {
  since: string;
  until: string;
  definitions: typeof ROOM_KIND_DEFINITIONS;
  rooms: RoomKindMetrics[];
  assistantRows: DoorCount[];
}

export async function recordedRoomMessages(
  projectId: string,
  since: Date,
  until: Date,
): Promise<RecordedMessage[]> {
  const rows = await db
    .select({
      place: conversationMessages.conversationId,
      externalId: conversations.externalId,
      role: conversationMessages.role,
      door: sql<string | null>`COALESCE(${conversationMessages.deliveryProof}->>'door',
        CASE WHEN ${conversationMessages.deliveryProof} IS NOT NULL THEN ${DELIVERED_REPLY} END)`,
      authorKey: conversationMessages.authorKey,
      authorLabel: conversationMessages.authorLabel,
      at: conversationMessages.createdAt,
      text: conversationMessages.content,
    })
    .from(conversationMessages)
    .innerJoin(conversations, eq(conversations.id, conversationMessages.conversationId))
    .where(
      and(
        eq(conversations.adapter, 'rocketchat'),
        inArray(conversationMessages.role, ['user', 'assistant']),
        gte(conversationMessages.createdAt, since),
        lt(conversationMessages.createdAt, until),
        sql`exists (select 1 from conversation_participants cp
          where cp.conversation_id = ${conversations.id} and cp.kind = 'handle'
            and cp.removed_at is null and cp.project_id = ${projectId})`,
        sql`(not exists (select 1 from conversation_participants o
               where o.conversation_id = ${conversations.id} and o.kind = 'handle'
                 and o.removed_at is null and o.project_id <> ${projectId})
             or exists (select 1 from conversation_nodes n
               where n.conversation_id = ${conversations.id} and n.project_id = ${projectId}))`,
      ),
    );
  return rows.flatMap((r) => {
    const [, room, thread] = r.externalId.split(' ');
    if (!room) return [];
    return [{ ...r, room, thread: thread ?? 'top' }];
  });
}

async function ownersOfRooms(projectId: string): Promise<Map<string, string | null>> {
  const owners = new Map<string, string | null>();
  for (const room of await heldRoomsOfProject(projectId)) {
    owners.set(room.rid, owners.get(room.rid) ?? (await ownerForProject(room, projectId)));
  }
  return owners;
}

/** The pilot's comparison for one project over `[since, until)` (default the last week). */
export async function readRoomKindMetrics(
  projectId: string,
  window: { since?: Date; until?: Date } = {},
): Promise<RoomKindRead> {
  const until = window.until ?? new Date();
  const since =
    window.since ?? new Date(until.getTime() - ROOM_KIND_DEFAULT_DAYS * 24 * 60 * 60_000);
  const bound = await boundRidsOfProject(projectId);
  const messages = (await recordedRoomMessages(projectId, since, until)).filter((m) =>
    bound.has(m.room),
  );
  return {
    since: since.toISOString(),
    until: until.toISOString(),
    definitions: ROOM_KIND_DEFINITIONS,
    rooms: roomKindMetricsOf(messages, await ownersOfRooms(projectId)),
    assistantRows: assistantRowsByDoor(messages),
  };
}
