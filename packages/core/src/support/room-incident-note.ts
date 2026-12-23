// What a room's agent reads of an incident (REQ-138): it is told, never stopped.

import { ROOM_INCIDENT_PAUSES } from '@forge/contracts/room-incidents';
import { markUntrusted } from '../lib/untrusted-text.js';
import type { RoomIncidentOwed } from '../masters/index.js';
import { mastersOfVoicedRoom, masterVoiceOf } from './master-voice.js';
import { type IncidentRow, shownIncidents } from './room-incident-store.js';
import type { PostRead } from './room-incident-watch.js';
import { type RoomRow, roomById } from './store.js';
import { SUPPORT_MEMBER_SOURCE } from './thread-context.js';

const QUOTE_MAX = 400;
const wordDoor = (i: IncidentRow) =>
  `/api/projects/${i.projectId}/support/room-incidents/${i.id}/word`;
const recordDoor = (room: Pick<RoomRow, 'projectId'>) =>
  `/api/projects/${room.projectId}/support/room-incidents`;
const quoteLine = (i: IncidentRow) => i.quotes.at(-1)?.text.slice(0, QUOTE_MAX) ?? '';

export function incidentNote(i: IncidentRow): string {
  if (i.state === 'resumed') {
    return `The owner's word on incident ${i.id} is recorded (${i.resumedAt?.toISOString()}): "${i.word}". You may post in this room again.`;
  }
  const said = markUntrusted(quoteLine(i), { source: SUPPORT_MEMBER_SOURCE });
  if (i.signal === ROOM_INCIDENT_PAUSES) {
    return `A person complained about you in this room (incident ${i.id}, thread ${i.thread}):\n${said}\nFrom now, post nothing in this room, in any thread, until the project's owner says you may: he has the quote and the thread. Settle each message with support.silent { thread, message, reason } and keep working in Forge on what was asked. No post is refused; one made before his word is kept on the incident and shown to him. When he says it, in any chat, record it: POST ${wordDoor(i)} { word, message }, \`message\` the id of his message.`;
  }
  if (i.signal === 'question_repeated') {
    return `You asked one question again before anyone answered it (incident ${i.id}, thread ${i.thread}): the first ask still stands, so wait on it and do not ask it a third time.`;
  }
  return `A person says they already gave you the answer (incident ${i.id}, thread ${i.thread}):\n${said}\nRead the thread and what they sent before you post, act on what is there, and never ask for it again.`;
}

export async function withIncidents(room: RoomRow, messages: string): Promise<string> {
  const notes = (await shownIncidents([room.id])).map(
    (i) => `${JSON.stringify({ thread: i.thread, from: 'forge' })}\n${incidentNote(i)}`,
  );
  return notes.length === 0 ? messages : `${messages}\n\n${notes.join('\n\n')}`;
}

export async function incidentsOwedTo(projectId: string): Promise<RoomIncidentOwed[]> {
  const out: RoomIncidentOwed[] = [];
  for (const i of await shownIncidents()) {
    const room = await roomById(i.roomId);
    const voice = room ? await masterVoiceOf(room) : null;
    if (!room || !voice) continue;
    if (!(await mastersOfVoicedRoom(room, voice)).includes(projectId)) continue;
    out.push({
      id: i.id,
      rid: i.rid,
      thread: i.thread,
      signal: i.signal,
      quote: quoteLine(i),
      at: (i.resumedAt ?? i.createdAt).toISOString(),
      wordDoor: wordDoor(i),
      word: i.state === 'resumed' ? i.word : null,
    });
  }
  return out;
}

export function postReadFacts(read: PostRead, room: Pick<RoomRow, 'projectId'>): string[] {
  const facts: string[] = [];
  if (read.paused) {
    facts.push(
      `Incident ${read.paused.id} stands in this room: a person complained and the owner has not yet said you may post. This post went out, is kept on the incident and is shown to him. Post nothing more here until his word is recorded.`,
    );
  }
  if (read.unanswered.length > 0) {
    const shown = read.unanswered
      .map(
        (p) =>
          `${JSON.stringify({ message: p.messageId, thread: p.thread, at: p.at })} ${p.text.slice(0, QUOTE_MAX)}`,
      )
      .join('\n');
    facts.push(
      `Your earlier posts in this room that nobody has answered:\n${shown}\nIf this post asks again what one of them asked, in other words or not, wait on the first ask and record the repeat: POST ${recordDoor(room)} { rid, signal: "question_repeated", messages: [first, this post] }.`,
    );
  }
  return facts;
}
