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

const NEVER_POSTED = ' You never posted in that thread.';

/** The act that settles an incident as not about the agent (ISS-2283 c137): it leaves this brief, the owners still read it. */
const settleLine = (i: RoomIncidentOwed) =>
  ` Where it is not about you (the quotes are people talking to each other, or you never spoke there), settle it with why and post nothing there: \`forge-runner api ${i.wordDoor.replace(/^\/api\//, '').replace(/\/word$/, '/settle')} -X POST -d '{"reason":"<why, as the thread shows it>"}'\`; it leaves this brief, and a stop said there later stands again.`;

function lineOf(i: RoomIncidentOwed): string {
  if (i.word !== null) {
    return ` The word on ${at(i)} is recorded: "${i.word}". You may post in that thread again.`;
  }
  if (i.stopped) {
    return ` STOP POSTING IN THREAD ${i.thread} OF ROOM ${i.rid}: a stop was said there (${at(i)}): ${quote(i)} Post nothing in that thread until the project's owner or the person who complained says you may; the room's other threads are not affected. This outranks every line below that asks for a post or a status in that thread, and a message waiting there waits on their word. Keep working on what was asked. No post is refused; one made before their word is kept on the incident and shown to the owner. When they say it, in any chat, record it: \`forge-runner api ${i.wordDoor.replace(/^\/api\//, '')} -X POST -d '{"word":"<their words>","message":"<the id of their message>"}'\`.`;
  }
  if (i.signal === ROOM_INCIDENT_CAREFUL) {
    return ` CARE IN THREAD ${i.thread} OF ROOM ${i.rid}: a person complained about you there (${at(i)}): ${quote(i)} You are not paused: before you post there, read the decisions that stand in that thread and the complaint, and say in your post what you changed. Only an explicit stop ('dừng', 'stop') said in that thread by the owner or the complainant stops you there; record it at \`${i.wordDoor.replace(/\/word$/, '/stop')}\` with the id of that message.${i.postedInThread === false ? NEVER_POSTED : i.postedInThread ? ' You have posted in that thread.' : ''}${settleLine(i)}`; // i18n-allow: the Vietnamese stop word a person says, read by meaning
  }
  if (i.signal === 'question_repeated') {
    return ` You asked one question again before anyone answered it (${at(i)}): ${quote(i)} Wait on the first ask, and do not ask it a third time.`;
  }
  return ` A person says they already gave the answer (${at(i)}): ${quote(i)} Read the thread and what they sent before you post, act on what is there, and never ask for it again.${settleLine(i)}`;
}
