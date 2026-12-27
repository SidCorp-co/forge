// An incident the agent recorded by meaning; core checks whose words the messages are, never what they mean.

import type { RoomIncidentRecord, RoomIncidentView } from '@forge/contracts/room-incidents';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { supportActions } from '../db/schema-support.js';
import { fileIncidentFeedback } from './room-incident-feedback.js';
import { REPEAT_WINDOW_MS } from './room-incident-read.js';
import {
  botWriters,
  incidentView,
  keepIncident,
  linesOf,
  postsBefore,
  quoteOf,
  standingComplaintIn,
} from './room-incident-store.js';
import { tellSoon } from './room-incident-watch.js';
import { type IncidentOutcome, refuseIncident } from './room-incident-word.js';
import { roomsOfProject } from './store.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function chatIdOf(given: string): Promise<string> {
  if (!UUID.test(given)) return given;
  const [m] = await db
    .select({ chat: conversationMessages.externalId })
    .from(conversationMessages)
    .where(eq(conversationMessages.id, given))
    .limit(1);
  if (m?.chat) return m.chat;
  const [a] = await db
    .select({ chat: supportActions.externalId })
    .from(supportActions)
    .where(eq(supportActions.id, given))
    .limit(1);
  return a?.chat ?? given;
}

const ms = (at: string) => new Date(at).getTime();

export async function recordIncident(
  projectId: string,
  body: RoomIncidentRecord,
  now = new Date(),
): Promise<IncidentOutcome<RoomIncidentView>> {
  const rooms = (await roomsOfProject(projectId)).filter((r) => r.rid === body.rid);
  const [room] = rooms;
  if (!room) {
    return refuseIncident(
      'ROOM_INCIDENT_ROOM_UNKNOWN',
      '/rid',
      `${body.rid} is no room a binding of this project names`,
    );
  }
  const isBot = await botWriters(room);
  const lines = (
    await linesOf(
      rooms.map((r) => r.id),
      new Date(now.getTime() - REPEAT_WINDOW_MS),
      new Date(now.getTime() + 1_000),
    )
  ).filter((l) => l.who === 'agent' || !isBot(l.authorKey, l.author));
  const cited = [];
  for (const [i, id] of body.messages.entries()) {
    const chat = lines.some((l) => l.messageId === id) ? id : await chatIdOf(id);
    const line = lines.find((l) => l.messageId === chat);
    if (!line) {
      return refuseIncident(
        'ROOM_INCIDENT_MESSAGE_UNKNOWN',
        `/messages/${i}`,
        `${id} is no message of room ${body.rid} in its last 7 days that a person or its agent wrote; name its chat message id or the transcript id the \`place\` act handed you`,
      );
    }
    cited.push(line);
  }
  const repeat = body.signal === 'question_repeated';
  const wanted = repeat ? 'agent' : 'member';
  const wrong = cited.findIndex((l) => l.who !== wanted);
  if (wrong >= 0) {
    return refuseIncident(
      'ROOM_INCIDENT_MESSAGE_WRONG_WRITER',
      `/messages/${wrong}`,
      repeat
        ? `question_repeated cites the agent's own posts, and ${body.messages[wrong]} is a person's`
        : `${body.signal} cites a message a person wrote, and ${body.messages[wrong]} is the agent's`,
    );
  }
  if (!repeat && cited.length !== 1) {
    return refuseIncident(
      'ROOM_INCIDENT_REPEAT_NEEDS_TWO',
      '/messages',
      `${body.signal} cites the one message of the person; send exactly one id, ${cited.length} given`,
    );
  }
  if (repeat && cited.length < 2) {
    return refuseIncident(
      'ROOM_INCIDENT_REPEAT_NEEDS_TWO',
      '/messages',
      'question_repeated cites the first ask and at least one repeat of it: send two ids or more, the oldest first',
    );
  }
  const ordered = [...cited].sort((a, b) => ms(a.at) - ms(b.at));
  const [first] = ordered;
  const [last] = ordered.slice(-1);
  if (!first || !last) throw new Error('support: a recorded incident cites no message');
  // a second complaint line of a thread already in careful mode joins that incident: the owners are told once of it
  const joined =
    repeat || body.signal !== 'complaint' ? null : await standingComplaintIn(room.id, last.thread);
  const row = await keepIncident(room, {
    signal: body.signal,
    subjectKey: joined?.subjectKey ?? first.messageId ?? `${first.thread}@${first.at}`,
    thread: last.thread,
    quotes: ordered.map(quoteOf),
    agentPosts: repeat ? [] : await postsBefore(room.id),
  });
  tellSoon(row);
  await fileIncidentFeedback(row);
  return { ok: true, value: incidentView(row) };
}
