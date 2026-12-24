// The explicit stop that holds an agent in one thread (REQ-138 revision 4, ISS-2138): the only pause there is. Core checks
// where the message was said and who wrote it, never what it means; the agent reads 'dừng' or 'stop' by meaning. // i18n-allow: the Vietnamese stop word a person says, read by meaning

import type { RoomIncidentStop, RoomIncidentView } from '@forge/contracts/room-incidents';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { incidentById, incidentOwnersOf, incidentView, stopThread } from './room-incident-store.js';
import {
  type IncidentOutcome,
  isParty,
  partiesOf,
  refuseIncident,
  WHO_MAY,
  writerOf,
} from './room-incident-word.js';
import { roomById } from './store.js';

const NOTHING = 'Nothing was recorded.';

/** The thread a person's message was said in, as the room recorded it. */
async function threadOfMessage(roomId: string, message: string): Promise<string | null> {
  const [row] = await db
    .select({ thread: supportActions.thread })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.externalId, message),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return row?.thread ?? null;
}

export async function recordStop(
  projectId: string,
  incidentId: string,
  input: RoomIncidentStop,
  now: Date = new Date(),
): Promise<IncidentOutcome<RoomIncidentView>> {
  const incident = await incidentById(incidentId);
  if (!incident || incident.projectId !== projectId) {
    return refuseIncident(
      'ROOM_INCIDENT_UNKNOWN',
      '/incident',
      `${incidentId} is no room incident of this project; list them with GET /api/projects/${projectId}/support/room-incidents`,
    );
  }
  if (incident.state === 'resumed') {
    return refuseIncident(
      'ROOM_INCIDENT_RESUMED',
      '/incident',
      `the word on incident ${incidentId} was recorded at ${incident.resumedAt?.toISOString()}: a stop after it is a new matter, recorded on a new incident of the thread`,
    );
  }
  if (incident.stoppedAt) return { ok: true, value: incidentView(incident) };
  const room = await roomById(incident.roomId);
  const writer = room ? await writerOf(room, input.message) : null;
  if (!room || !writer) {
    return refuseIncident(
      'ROOM_INCIDENT_WORD_NOT_OWNERS',
      '/message',
      `core holds no person's chat message ${input.message}: name the id of the message in which they said stop. ${NOTHING}`,
    );
  }
  const parties = await partiesOf(room, incident, await incidentOwnersOf(projectId));
  if (!isParty(writer, parties)) {
    return refuseIncident(
      'ROOM_INCIDENT_WORD_NOT_OWNERS',
      '/message',
      `message ${input.message} was written by none of ${WHO_MAY}, and only theirs stops the agent in a thread. ${NOTHING}`,
    );
  }
  const thread = await threadOfMessage(room.id, input.message);
  if (thread !== incident.thread) {
    return refuseIncident(
      'ROOM_INCIDENT_STOP_WRONG_THREAD',
      '/message',
      `message ${input.message} was said in ${thread ? `thread ${thread}` : 'no thread of this room'}, and incident ${incident.id} holds thread ${incident.thread}: a stop holds the thread it was said in and no other. ${NOTHING}`,
    );
  }
  const stopped = await stopThread(
    incident.id,
    { stoppedBy: writer.userId, stopMessageId: input.message, stopWord: input.word ?? null },
    now,
  );
  return { ok: true, value: incidentView(stopped ?? incident) };
}
