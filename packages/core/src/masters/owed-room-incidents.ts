import type { RoomIncidentSignal } from '@forge/contracts/room-incidents';
import { ROOM_INCIDENT_CAREFUL } from '@forge/contracts/room-incidents';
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
  /** The door the word that ends a stop is recorded at. */
  wordDoor: string;
  /** True only while an explicit stop stands in the incident's thread (ISS-2138); a complaint alone pauses nothing. */
  stopped: boolean;
  /** The owner's recorded word, once given. */
  word: string | null;
  /** Whether this master ever posted in the incident's thread (ISS-2287 c27). */
  postedInThread?: boolean;
}

let reader: ((projectId: string) => Promise<RoomIncidentOwed[]>) | null = null;
export function provideRoomIncidents(read: typeof reader): void {
  reader = read;
}
export const readRoomIncidents = async (projectId: string): Promise<RoomIncidentOwed[]> =>
  (await reader?.(projectId)) ?? [];

const quote = (i: RoomIncidentOwed) => markUntrusted(i.quote, { source: 'a room line' });
const at = (i: RoomIncidentOwed) => `room ${i.rid}, thread ${i.thread}, incident ${i.id}, ${i.at}`;

/** Said before the rooms' open messages: a thread an explicit stop holds outranks every line that asks for a post in it; a complaint alone only asks for care in its thread. */
export function roomIncidentsLine(incidents: readonly RoomIncidentOwed[] | undefined): string {
  return (incidents ?? []).map(lineOf).join('');
}

function lineOf(i: RoomIncidentOwed): string {
  if (i.word !== null) {
    return ` The word on ${at(i)} is recorded: "${i.word}". You may post in that thread again.`;
  }
  if (i.stopped) {
    return ` STOP POSTING IN THREAD ${i.thread} OF ROOM ${i.rid}: a stop was said there (${at(i)}): ${quote(i)} Post nothing in that thread until the project's owner or the person who complained says you may; the room's other threads are not affected. This outranks every line below that asks for a post or a status in that thread, and a message waiting there waits on their word. Keep working on what was asked. No post is refused; one made before their word is kept on the incident and shown to the owner. When they say it, in any chat, record it: \`forge-runner api ${i.wordDoor.replace(/^\/api\//, '')} -X POST -d '{"word":"<their words>","message":"<the id of their message>"}'\`.`;
  }
  if (i.signal === ROOM_INCIDENT_CAREFUL) {
    return careLine(i) + postedNote(i);
  }
  return otherLine(i);
}

/** Whether the master spoke in the thread: one that never did can say so and post nothing (ISS-2287 c27). */
const postedNote = (i: RoomIncidentOwed): string =>
  i.postedInThread === false
    ? ' You never posted in that thread: where the complaint is not about you, say so in your pass and post nothing there.'
    : i.postedInThread
      ? ' You have posted in that thread.'
      : '';

function careLine(i: RoomIncidentOwed): string {
  return ` CARE IN THREAD ${i.thread} OF ROOM ${i.rid}: a person complained about you there (${at(i)}): ${quote(i)} You are not paused: before you post there, read the decisions that stand in that thread and the complaint, and say in your post what you changed. Only an explicit stop ('dừng', 'stop') said in that thread by the owner or the complainant stops you there; record it at \`${i.wordDoor.replace(/\/word$/, '/stop')}\` with the id of that message.`; // i18n-allow: the Vietnamese stop word a person says, read by meaning
}

function otherLine(i: RoomIncidentOwed): string {
  if (i.signal === 'question_repeated') {
    return ` You asked one question again before anyone answered it (${at(i)}): ${quote(i)} Wait on the first ask, and do not ask it a third time.`;
  }
  return ` A person says they already gave the answer (${at(i)}): ${quote(i)} Read the thread and what they sent before you post, act on what is there, and never ask for it again.`;
}
