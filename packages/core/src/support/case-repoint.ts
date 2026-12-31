// The room side of carrying a room agent's cases to the master (ISS-1885, REQ-128 BC-14): which cases a room's agent asked
// (`case_say` on its record), and which rooms are voiced, so the same move runs when a room converts and as the
// recovery sweep for rooms converted before it did. The case writes are the cases module's (`cases/repoint.ts`).

import { and, eq, sql } from 'drizzle-orm';
import { repointCasesToMaster } from '../cases/index.js';
import { db } from '../db/client.js';
import { integrationBindings } from '../db/schema-project-config.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { repointAgentlessWaits } from './room-agent-seat.js';
import type { RoomRow } from './store.js';

/** Moves the unresolved cases this room's agent asked to the master (`cases/repoint.ts`); returns the ids it moved. */
export async function repointRoomCases(
  room: Pick<RoomRow, 'id' | 'principalUserId'>,
): Promise<string[]> {
  // a case another room's agent said in after this room's is that agent's now (the operations room's agent shares
  // the room-agent seat): a wait on it is a wait on a live agent, never carried to the master (BC-14)
  const asked = await db
    .selectDistinct({ id: sql<string>`${supportActions.output} ->> 'case'` })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.tool, 'case_say'),
        sql`NOT EXISTS (
          SELECT 1 FROM support_actions later
           WHERE later.tool = 'case_say'
             AND later.output ->> 'case' = ${supportActions.output} ->> 'case'
             AND later.room_id <> ${supportActions.roomId}
             AND later.created_at > ${supportActions.createdAt})`,
      ),
    );
  return repointCasesToMaster(asked.map((r) => r.id).filter(Boolean), room.principalUserId);
}

/** The rooms whose active binding names `masterVoice`, each re-pointed, then every wait on a room agent no room still has; the sweep for rooms converted before the conversion path did it. */
export async function repointVoicedRoomCases(): Promise<number> {
  const voiced = await db
    .select({ id: supportRooms.id, principalUserId: supportRooms.principalUserId })
    .from(supportRooms)
    .innerJoin(integrationBindings, eq(integrationBindings.id, supportRooms.bindingId))
    .where(
      and(eq(integrationBindings.active, true), sql`${integrationBindings.config} ? 'masterVoice'`),
    );
  let n = 0;
  for (const room of voiced) n += (await repointRoomCases(room)).length;
  return n + (await repointAgentlessWaits());
}
