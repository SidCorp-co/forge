import type { RoomIncidentSignal } from '@forge/contracts/room-incidents';
import { ROOM_INCIDENT_PAUSES } from '@forge/contracts/room-incidents';
import { markUntrusted } from '../lib/untrusted-text.js';

/** An incident of a room this master voices (REQ-138), shown to it and never counted as work. */
export interface RoomIncidentOwed {
  id: string;
  rid: string;
  thread: string;
  signal: RoomIncidentSignal;
  /** What the person wrote, or the question asked again. */
  quote: string;
  at: string;
  /** The door the owner's word is recorded at. */
  wordDoor: string;
  /** The owner's recorded word, once given. */
  word: string | null;
}

let reader: ((projectId: string) => Promise<RoomIncidentOwed[]>) | null = null;
export function provideRoomIncidents(read: typeof reader): void {
  reader = read;
}
export const readRoomIncidents = async (projectId: string): Promise<RoomIncidentOwed[]> =>
  (await reader?.(projectId)) ?? [];

const quote = (i: RoomIncidentOwed) => markUntrusted(i.quote, { source: 'a room line' });
const at = (i: RoomIncidentOwed) => `room ${i.rid}, thread ${i.thread}, incident ${i.id}, ${i.at}`;

/** Said before the rooms' open messages: a paused room outranks every line that asks for a post in it. */
export function roomIncidentsLine(incidents: readonly RoomIncidentOwed[] | undefined): string {
  return (incidents ?? []).map(lineOf).join('');
}

function lineOf(i: RoomIncidentOwed): string {
  if (i.word !== null) {
    return ` The owner's word on ${at(i)} is recorded: "${i.word}". You may post in that room again.`;
  }
  if (i.signal === ROOM_INCIDENT_PAUSES) {
    return ` STOP POSTING IN ROOM ${i.rid}: a person complained about you there (${at(i)}): ${quote(i)} Post nothing in that room, in any thread, until the project's owner says you may; this outranks every line below that asks for a post or a status there, and a message waiting there waits on his word. Keep working on what was asked. No post is refused; one made before his word is kept on the incident and shown to him. When he says it, in any chat, record it: \`forge-runner api ${i.wordDoor.replace(/^\/api\//, '')} -X POST -d '{"word":"<his words>","message":"<the id of his message>"}'\`.`;
  }
  if (i.signal === 'question_repeated') {
    return ` You asked one question again before anyone answered it (${at(i)}): ${quote(i)} Wait on the first ask, and do not ask it a third time.`;
  }
  return ` A person says they already gave the answer (${at(i)}): ${quote(i)} Read the thread and what they sent before you post, act on what is there, and never ask for it again.`;
}
