// A master's words posted into a room the users read (ISS-1535), counted per room for the reply bars
// (`reply-metrics.ts:barBreaches`, rule `coordination_post`). Moved out of `reply-metrics.ts` for its line cap.

import { and, eq, gte, inArray, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { teamOnlyRoom } from './grants.js';

const USER_ROOM_KINDS = ['support', 'agent'] as const;

/**
 * The rooms the users read where a master's words were posted over `[since, until)`, and how many
 * (ISS-1535). The master's post door refuses such a post by name (`master-post.ts`), so a row here is a
 * path that got round it: counted, never read, and named per room.
 */
export async function readCoordinationPosts(
  since: Date,
  until: Date,
  projectId?: string,
): Promise<Map<string, number>> {
  const rows = await db
    .select({ room: supportRooms })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.tool, 'master_post'),
        inArray(supportActions.kind, ['routed', 'announced']),
        inArray(supportRooms.kind, [...USER_ROOM_KINDS]),
        gte(supportActions.createdAt, since),
        lt(supportActions.createdAt, until),
        ...(projectId ? [eq(supportActions.projectId, projectId)] : []),
      ),
    );
  const counts = new Map<string, number>();
  for (const { room } of rows) {
    // a channel agent's owner room is the team's: a master posts there by design
    if (await teamOnlyRoom(room)) continue;
    counts.set(room.rid, (counts.get(room.rid) ?? 0) + 1);
  }
  return counts;
}
