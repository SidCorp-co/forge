// The threads a project's master calls its own (ISS-2227): the thread each room it holds records for it, and the thread a
// shared operations room held by ANOTHER project records for it. Before, only rooms the project held counted, so a
// project whose thread lives in the shared room another project holds read no thread as its own.

import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportRooms } from '../db/schema-support.js';
import { heldRoomsOfProject } from './rooms.js';
import { projectThreadOfRoom } from './thread.js';

export async function ownThreadsOf(projectId: string): Promise<{ rid: string; thread: string }[]> {
  // read side by side: one after another, each read waited behind the whole owed read (ISS-2304 r11)
  const [held, shared] = await Promise.all([
    heldRoomsOfProject(projectId),
    db
      .select()
      .from(supportRooms)
      .where(and(eq(supportRooms.kind, 'operations'), eq(supportRooms.scope, 'forge'))),
  ]);
  const rooms = [...held];
  for (const room of shared) if (!rooms.some((r) => r.id === room.id)) rooms.push(room);
  const threads = await Promise.all(rooms.map((room) => projectThreadOfRoom(room, projectId)));
  const out = new Map<string, { rid: string; thread: string }>();
  rooms.forEach((room, i) => {
    const thread = threads[i];
    if (thread) out.set(`${room.rid}\u0000${thread}`, { rid: room.rid, thread });
  });
  return [...out.values()];
}
