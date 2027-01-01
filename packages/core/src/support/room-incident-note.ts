// What a room's agent reads of an incident: told, never stopped by it; only an explicit stop in its thread holds the agent (ISS-2138).

import { ROOM_INCIDENT_CAREFUL } from '@forge/contracts/room-incidents';
import { and, eq, gt, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import type { RoomIncidentOwed } from '../masters/index.js';
import { mastersOfVoicedRoom, masterVoiceOf } from './master-voice.js';
import { placedProjectsOf } from './placed-owner.js';
import { threadDecisionLines } from './room-incident-careful.js';
import { type IncidentRow, shownIncidents } from './room-incident-store.js';
import type { PostRead } from './room-incident-watch.js';
import { roomIsBound } from './rooms.js';
import { type RoomRow, roomById } from './store.js';
import { threadProjectsOf } from './technical-channel.js';
import { answersThread } from './thread-answer.js';
import { SUPPORT_MEMBER_SOURCE } from './thread-context.js';

const QUOTE_MAX = 400;
const wordDoor = (i: IncidentRow, projectId = i.projectId) =>
  `/api/projects/${projectId}/support/room-incidents/${i.id}/word`;
const stopDoor = (i: IncidentRow) =>
  `/api/projects/${i.projectId}/support/room-incidents/${i.id}/stop`;
const recordDoor = (room: Pick<RoomRow, 'projectId'>) =>
  `/api/projects/${room.projectId}/support/room-incidents`;
const quoteLine = (i: IncidentRow) => i.quotes.at(-1)?.text.slice(0, QUOTE_MAX) ?? '';

export function incidentNote(i: IncidentRow, decisions: readonly string[] = []): string {
  if (i.state === 'resumed') {
    return `The word on incident ${i.id} is recorded (${i.resumedAt?.toISOString()}): "${i.word}". You may post in thread ${i.thread} again.`;
  }
  const said = markUntrusted(quoteLine(i), { source: SUPPORT_MEMBER_SOURCE });
  if (i.stoppedAt) {
    return `You are stopped in this thread (incident ${i.id}, thread ${i.thread}): ${i.stopWord ? `"${markUntrusted(i.stopWord, { source: SUPPORT_MEMBER_SOURCE })}"` : 'a stop'} was said here (message ${i.stopMessageId}, ${i.stoppedAt.toISOString()}). Post nothing in this thread until the same people say you may; other threads of the room are not affected. Settle each message here with support.silent { thread, message, reason } and keep working in Forge on what was asked. No post is refused; one made now is kept on the incident and shown to the owner. When the owner or the author of the quoted complaint says you may, record it: POST ${wordDoor(i)} { word, message }, \`message\` the id of their message.`;
  }
  if (i.signal === ROOM_INCIDENT_CAREFUL) {
    const held =
      decisions.length > 0
        ? decisions.map((d) => `- ${d}`).join('\n')
        : '- none recorded in this thread';
    return `A person complained about you in this thread (incident ${i.id}, thread ${i.thread}):\n${said}\nThis thread is in careful mode, which pauses nothing: you answer here as the work needs. Before you answer, read the decisions that stand in this thread and the complaint above, and your reply says what you changed in answer to it.\nDecisions that stand in this thread:\n${held}\nOnly an explicit stop ('d\u1eebng', 'stop') said in this thread by the binding's or organization's owner or by the author of the complaint stops you; when one is said, record it: POST ${stopDoor(i)} { message, word? }, \`message\` the id of that message. Other threads of the room get none of this.`;
  }
  if (i.signal === 'question_repeated') {
    return `You asked one question again before anyone answered it (incident ${i.id}, thread ${i.thread}): the first ask still stands, so wait on it and do not ask it a third time.`;
  }
  return `A person says they already gave you the answer (incident ${i.id}, thread ${i.thread}):\n${said}\nRead the thread and what they sent before you post, act on what is there, and never ask for it again.`;
}

export async function withIncidents(
  room: RoomRow,
  messages: string,
  threads: ReadonlySet<string>,
): Promise<string> {
  const here = (await shownIncidents([room.id])).filter((i) => threads.has(i.thread));
  const notes = await Promise.all(
    here.map(async (i) => {
      const careful = i.state === 'standing' && i.signal === ROOM_INCIDENT_CAREFUL && !i.stoppedAt;
      const decisions = careful ? await threadDecisionLines(room.id, i.thread) : [];
      return `${JSON.stringify({ thread: i.thread, from: 'forge' })}\n${incidentNote(i, decisions)}`;
    }),
  );
  return notes.length === 0 ? messages : `${messages}\n\n${notes.join('\n\n')}`;
}

function lastComplaintAt(i: IncidentRow): Date {
  const quoted = i.quotes.map((q) => Date.parse(q.at)).filter((t) => !Number.isNaN(t));
  return new Date(Math.max(i.createdAt.getTime(), ...quoted));
}

// drops CARE only (ISS-2248); a stop is ended by the word alone, never by a post (ISS-2138)
async function deliveredMasterAnswerSinceComplaint(
  i: IncidentRow,
  projectId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, i.rid),
        eq(supportActions.thread, i.thread),
        answersThread,
        isNotNull(supportActions.externalId),
        sql`COALESCE(${supportActions.input}->>'for', ${supportActions.projectId}::text) = ${projectId}`,
        gt(supportActions.createdAt, lastComplaintAt(i)),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** What one room says of an incident in it, read once per room, never once per incident or thread. */
interface RoomReading {
  room: RoomRow;
  voiced: boolean;
  tells: (thread: string) => Promise<boolean>;
}

async function roomReading(roomId: string, projectId: string): Promise<RoomReading | null> {
  const room = await roomById(roomId);
  const voice = room ? await masterVoiceOf(room) : null;
  // a room its binding no longer names takes no post, so its incidents leave the brief (ISS-2283 c137, FB-1706)
  if (!room || !voice || !(await roomIsBound(room))) return null;
  const [masters, projectOf] = await Promise.all([
    mastersOfVoicedRoom(room, voice),
    threadProjectsOf(room),
  ]);
  const tells = async (thread: string): Promise<boolean> => {
    if (room.kind === 'operations' && room.scope === 'forge')
      return projectOf(thread) === projectId;
    if (masters.length < 2) return true;
    const placed = await placedOnThread(room.rid, thread);
    return placed.size > 0 ? placed.has(projectId) : room.projectId === projectId;
  };
  return { room, voiced: masters.includes(projectId), tells };
}

async function placedOnThread(rid: string, thread: string): Promise<Set<string>> {
  const messages = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
      ),
    );
  return new Set([...(await placedProjectsOf(messages)).values()].flat());
}

export async function incidentsOwedTo(projectId: string): Promise<RoomIncidentOwed[]> {
  const shown = await shownIncidents();
  const rooms = new Map<string, Promise<RoomReading | null>>();
  for (const i of shown) {
    if (!rooms.has(i.roomId)) rooms.set(i.roomId, roomReading(i.roomId, projectId));
  }
  const owed = await Promise.all(shown.map((i) => owedOf(i, projectId, rooms.get(i.roomId))));
  return owed.filter((o): o is RoomIncidentOwed => o !== null);
}

async function owedOf(
  i: IncidentRow,
  projectId: string,
  reading: Promise<RoomReading | null> | undefined,
): Promise<RoomIncidentOwed | null> {
  const read = await reading;
  if (!read?.voiced) return null;
  if (!(await read.tells(i.thread))) return null;
  const careful = i.state === 'standing' && !i.stoppedAt && i.signal === ROOM_INCIDENT_CAREFUL;
  if (careful && (await deliveredMasterAnswerSinceComplaint(i, projectId))) return null;
  return {
    id: i.id,
    rid: i.rid,
    thread: i.thread,
    signal: i.signal,
    quote: quoteLine(i),
    at: (i.resumedAt ?? i.createdAt).toISOString(),
    wordDoor: wordDoor(i, projectId),
    word: i.state === 'resumed' ? i.word : null,
    stopped: i.state === 'standing' && i.stoppedAt !== null,
    ...(careful ? { postedInThread: await masterPostedIn(i, projectId) } : {}),
  };
}

async function masterPostedIn(i: IncidentRow, projectId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, i.rid),
        eq(supportActions.thread, i.thread),
        eq(supportActions.tool, 'master_post'),
        isNotNull(supportActions.externalId),
        sql`COALESCE(${supportActions.input}->>'for', ${supportActions.projectId}::text) = ${projectId}`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

export function postReadFacts(read: PostRead, room: Pick<RoomRow, 'projectId'>): string[] {
  const facts: string[] = [];
  if (read.stopped) {
    facts.push(
      `Incident ${read.stopped.id} holds you stopped in this thread: a stop was said here and no word has ended it. This post went out, is kept on the incident and is shown to the owner. Post nothing more in this thread until their word is recorded.`,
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
