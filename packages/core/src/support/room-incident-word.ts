// The owner's word on an incident (REQ-138 BC-4): core checks who wrote the message, never what it means.

import type { Refusal } from '@forge/contracts/refusal';
import type {
  RoomIncidentRefusalCode,
  RoomIncidentView,
  RoomIncidentWord,
} from '@forge/contracts/room-incidents';
import { and, desc, eq } from 'drizzle-orm';
import { resolveSpeaker } from '../assistant/index.js';
import { db } from '../db/client.js';
import { conversationMessages, conversations } from '../db/schema-conversations.js';
import { incidentById, incidentOwnersOf, incidentView, resumeRoom } from './room-incident-store.js';
import { type RoomRow, roomById } from './store.js';
import { roomAuth } from './thread.js';

export type IncidentOutcome<T> = { ok: true; value: T } | { ok: false; refusals: Refusal[] };
export const refuseIncident = <T>(
  code: RoomIncidentRefusalCode,
  path: string,
  detail: string,
): IncidentOutcome<T> => ({ ok: false, refusals: [{ code, path, detail }] });

const NOTHING = 'Nothing was recorded and the incident stands.';

async function writerOf(
  room: RoomRow,
  message: string,
): Promise<{ userId: string | null; at: Date } | null> {
  const [row] = await db
    .select({
      userId: conversationMessages.authorUserId,
      key: conversationMessages.authorKey,
      at: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .innerJoin(conversations, eq(conversations.id, conversationMessages.conversationId))
    .where(
      and(
        eq(conversationMessages.externalId, message),
        eq(conversationMessages.role, 'user'),
        eq(conversations.adapter, 'rocketchat'),
      ),
    )
    .orderBy(desc(conversationMessages.createdAt))
    .limit(1);
  if (!row) return null;
  if (row.userId || !row.key) return { userId: row.userId, at: row.at };
  const { namespace } = await roomAuth(room);
  const who = await resolveSpeaker(
    { source: 'rocketchat', namespace, externalId: row.key },
    room.projectId,
  );
  return { userId: who.linked ? who.userId : null, at: row.at };
}

export async function recordWord(
  projectId: string,
  incidentId: string,
  caller: { userId: string; agent: boolean },
  input: RoomIncidentWord,
  now: Date = new Date(),
): Promise<IncidentOutcome<{ resumed: RoomIncidentView[] }>> {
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
      `the owner's word on incident ${incidentId} was recorded at ${incident.resumedAt?.toISOString()}: posting there stands already`,
    );
  }
  const owners = await incidentOwnersOf(projectId);
  let by = caller.userId;
  if (caller.agent || input.message) {
    if (!input.message) {
      return refuseIncident(
        'ROOM_INCIDENT_WORD_UNCITED',
        '/message',
        `an agent records the owner's word, never its own: name in \`message\` the id of the chat message he said it in, or the owner records it himself. ${NOTHING}`,
      );
    }
    const room = await roomById(incident.roomId);
    const writer = room ? await writerOf(room, input.message) : null;
    if (!writer) {
      return refuseIncident(
        'ROOM_INCIDENT_WORD_NOT_OWNERS',
        '/message',
        `core holds no person's chat message ${input.message}: name the id of a message the owner wrote in a chat Forge reads. ${NOTHING}`,
      );
    }
    if (!writer.userId || !owners.includes(writer.userId)) {
      return refuseIncident(
        'ROOM_INCIDENT_WORD_NOT_OWNERS',
        '/message',
        `message ${input.message} was written by no account linked to an owner of this room's binding or of its organization, and only an owner's word ends the pause. ${NOTHING}`,
      );
    }
    if (writer.at < incident.createdAt) {
      return refuseIncident(
        'ROOM_INCIDENT_WORD_NOT_OWNERS',
        '/message',
        `message ${input.message} was written at ${writer.at.toISOString()}, before the incident (${incident.createdAt.toISOString()}), so it is no word on it. ${NOTHING}`,
      );
    }
    by = writer.userId;
  } else if (!owners.includes(caller.userId)) {
    return refuseIncident(
      'ROOM_INCIDENT_WORD_NOT_OWNERS',
      '',
      `only an owner of this room's binding or of its organization ends the pause in his own name; name the chat message he said it in as \`message\`. ${NOTHING}`,
    );
  }
  const resumed = await resumeRoom(
    incident,
    { word: input.word, wordBy: by, wordMessageId: input.message ?? null },
    now,
  );
  return { ok: true, value: { resumed: resumed.map(incidentView) } };
}
