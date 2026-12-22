// A project's master answers a check firing core handed it (ISS-1855, REQ-130 BC-2): an owner notice, a
// morning reminder, a scheduled check. The firing is a core note in a room's record and its notice says
// to answer with `support.check_result`, an act of the room's own session; a room its master voices
// holds none, so the same act is admitted to the project's master for a firing its project's rooms hold,
// and the finding is posted and screened exactly as the session's would be. The master chooses the words.

import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { actorFor, can, projectResource } from '../permissions/index.js';
import { masterReach } from './master-post.js';
import type { RoomRow } from './store.js';

/** The room of the project's reach whose record holds the firing `check`, for a caller who may write the project; else null. */
export async function masterCheckRoom(
  caller: { userId: string; projectId: string },
  check: string,
): Promise<RoomRow | null> {
  if (!(await can(actorFor(caller.userId), 'project.write', projectResource(caller.projectId)))) {
    return null;
  }
  const { rooms } = await masterReach(caller.projectId, undefined);
  const [row] = await db
    .select({ roomId: supportActions.roomId })
    .from(supportActions)
    .where(
      and(
        inArray(
          supportActions.roomId,
          rooms.map((r) => r.room.id),
        ),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
        eq(supportActions.thread, check),
      ),
    )
    .limit(1);
  return rooms.find((r) => r.room.id === row?.roomId)?.room ?? null;
}
