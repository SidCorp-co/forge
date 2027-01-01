// The word that ends a stop on an incident's thread (REQ-138 BC-4, ISS-2138): core checks who wrote the message, never what
// it means. The people who may say it are the binding's and the organization's owners and the author of a quoted complaint.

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
import { threadOwnersOf } from './notice-project.js';
import {
  type IncidentRow,
  incidentById,
  incidentOwnersOf,
  incidentsOf,
  incidentView,
  resumeThread,
  siblingIncidentsOf,
} from './room-incident-store.js';
import { type RoomRow, roomById } from './store.js';
import { roomAuth } from './thread.js';

export type IncidentOutcome<T> = { ok: true; value: T } | { ok: false; refusals: Refusal[] };
export const refuseIncident = <T>(
  code: RoomIncidentRefusalCode,
  path: string,
  detail: string,
): IncidentOutcome<T> => ({ ok: false, refusals: [{ code, path, detail }] });

const NOTHING = 'Nothing was recorded and the incident stands.';

export interface Writer {
  userId: string | null;
  key: string | null;
  at: Date;
}

export async function writerOf(room: RoomRow, message: string): Promise<Writer | null> {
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
  if (row.userId || !row.key) return { userId: row.userId, key: row.key, at: row.at };
  const { namespace } = await roomAuth(room);
  const who = await resolveSpeaker(
    { source: 'rocketchat', namespace, externalId: row.key },
    room.projectId,
  );
  return { userId: who.linked ? who.userId : null, key: row.key, at: row.at };
}

export interface Parties {
  userIds: Set<string>;
  keys: Set<string>;
}

/** Who may stop an incident's thread and let it go on: the owners, and whoever wrote a message the incident quotes. */
export async function partiesOf(
  room: RoomRow | null,
  incident: IncidentRow,
  owners: readonly string[],
): Promise<Parties> {
  const parties: Parties = { userIds: new Set(owners), keys: new Set() };
  if (!room) return parties;
  for (const q of incident.quotes) {
    const quoted = q.messageId ? await writerOf(room, q.messageId) : null;
    if (quoted?.userId) parties.userIds.add(quoted.userId);
    if (quoted?.key) parties.keys.add(quoted.key);
  }
  return parties;
}

export async function incidentFor(
  projectId: string,
  incidentId: string,
): Promise<IncidentRow | null> {
  const incident = await incidentById(incidentId);
  if (!incident || incident.projectId === projectId) return incident;
  const room = await roomById(incident.roomId);
  return room && (await threadOwnersOf(room, incident.thread)).includes(projectId)
    ? incident
    : null;
}

export async function incidentsReadBy(projectId: string, limit = 100): Promise<IncidentRow[]> {
  const [own, siblings] = await Promise.all([
    incidentsOf(projectId, limit),
    siblingIncidentsOf(projectId, limit),
  ]);
  const rooms = new Map<string, Promise<RoomRow | null>>();
  const ofThread = await Promise.all(
    siblings.map(async (i) => {
      if (!rooms.has(i.roomId)) rooms.set(i.roomId, roomById(i.roomId));
      const room = await rooms.get(i.roomId);
      return room && (await threadOwnersOf(room, i.thread)).includes(projectId) ? [i] : [];
    }),
  );
  return [...own, ...ofThread.flat()]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, limit);
}

export const unknownIncident = <T>(projectId: string, incidentId: string): IncidentOutcome<T> =>
  refuseIncident(
    'ROOM_INCIDENT_UNKNOWN',
    '/incident',
    `${incidentId} is no room incident of this project nor of a thread of this project; list them with GET /api/projects/${projectId}/support/room-incidents`,
  );

export const isParty = (w: Writer, p: Parties): boolean =>
  (w.userId !== null && p.userIds.has(w.userId)) || (w.key !== null && p.keys.has(w.key));

export const WHO_MAY =
  "an owner of this room's binding or of its organization, or the author of a message quoted on the incident";

export async function recordWord(
  projectId: string,
  incidentId: string,
  caller: { userId: string; agent: boolean },
  input: RoomIncidentWord,
  now: Date = new Date(),
): Promise<IncidentOutcome<{ resumed: RoomIncidentView[] }>> {
  const incident = await incidentFor(projectId, incidentId);
  if (!incident) return unknownIncident(projectId, incidentId);
  if (incident.state === 'resumed') {
    return refuseIncident(
      'ROOM_INCIDENT_RESUMED',
      '/incident',
      `the word on incident ${incidentId} was recorded at ${incident.resumedAt?.toISOString()}: posting there stands already`,
    );
  }
  if (incident.state === 'settled') {
    return refuseIncident(
      'ROOM_INCIDENT_SETTLED',
      '/incident',
      `incident ${incidentId} was settled as not about the agent at ${incident.settledAt?.toISOString()} ("${incident.settleReason}"): nothing holds posting in that thread, so there is no stop or care for a word to end. ${NOTHING}`,
    );
  }
  const owners = await incidentOwnersOf(incident.projectId);
  const room = await roomById(incident.roomId);
  const parties = await partiesOf(room, incident, owners);
  let by: string | null = caller.userId;
  if (caller.agent || input.message) {
    if (!input.message) {
      return refuseIncident(
        'ROOM_INCIDENT_WORD_UNCITED',
        '/message',
        `an agent records the word of an owner or of the complaint's author, never its own: name in \`message\` the id of the chat message they said it in, or they record it themselves. ${NOTHING}`,
      );
    }
    const writer = room ? await writerOf(room, input.message) : null;
    if (!writer) {
      return refuseIncident(
        'ROOM_INCIDENT_WORD_NOT_OWNERS',
        '/message',
        `core holds no person's chat message ${input.message}: name the id of a message ${WHO_MAY} wrote in a chat Forge reads. ${NOTHING}`,
      );
    }
    if (!isParty(writer, parties)) {
      return refuseIncident(
        'ROOM_INCIDENT_WORD_NOT_OWNERS',
        '/message',
        `message ${input.message} was written by none of ${WHO_MAY}, and only theirs ends a stop. ${NOTHING}`,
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
  } else if (!parties.userIds.has(caller.userId)) {
    return refuseIncident(
      'ROOM_INCIDENT_WORD_NOT_OWNERS',
      '',
      `only ${WHO_MAY} records a word in their own name; name the chat message they said it in as \`message\`. ${NOTHING}`,
    );
  }
  const resumed = await resumeThread(
    incident,
    { word: input.word, wordBy: by, wordMessageId: input.message ?? null },
    now,
  );
  return { ok: true, value: { resumed: resumed.map(incidentView) } };
}
