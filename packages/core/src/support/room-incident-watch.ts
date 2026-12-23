// The live reading of a bound room (REQ-138): nothing here refuses or rewrites a post.

import type { Tx } from '../db/client.js';
import { logger } from '../lib/logger.js';
import { isBotShaped, isMachineNotice } from './master-voice-person.js';
import { firstAskOf, memberSignalOf, type RoomLine } from './room-incident-read.js';
import {
  addPostAnyway,
  botWriters,
  type IncidentRow,
  keepIncident,
  pauseOf,
  postsBefore,
  quoteOf,
  recentLines,
} from './room-incident-store.js';
import { tellIncident } from './room-incident-tell.js';
import type { RoomRow } from './store.js';

export function tellSoon(incident: IncidentRow): void {
  void tellIncident(incident.id).catch((err) =>
    logger.error(
      { err, incident: incident.id },
      'support: a room incident is not told yet; the sweep tells it',
    ),
  );
}

export async function readMemberMessage(
  tx: Tx,
  room: RoomRow,
  message: {
    id: string;
    thread: string;
    text: string;
    at: Date;
    author: { key: string; label: string | null };
    addressed: RoomLine['addressed'];
    bot: boolean;
  },
): Promise<IncidentRow | null> {
  const { text, author } = message;
  if (message.bot || isMachineNotice(text) || isBotShaped(text)) return null;
  const signal = memberSignalOf(text, message.addressed);
  if (!signal) return null;
  if ((await botWriters(room))(author.key, author.label)) return null;
  return keepIncident(
    room,
    {
      signal,
      subjectKey: message.id,
      thread: message.thread,
      quotes: [
        {
          messageId: message.id,
          thread: message.thread,
          author: author.label ?? author.key,
          text,
          at: message.at.toISOString(),
        },
      ],
      agentPosts: await postsBefore(room.id, tx),
    },
    tx,
  );
}

export interface PostRead {
  paused: IncidentRow | null;
  repeated: IncidentRow | null;
}

export async function readAgentPost(
  room: RoomRow,
  post: { messageId: string | null; thread: string; text: string },
): Promise<PostRead> {
  try {
    const now = new Date();
    const line: RoomLine = {
      ...post,
      who: 'agent',
      author: null,
      authorKey: null,
      at: now.toISOString(),
    };
    const paused = await pauseOf(room.id);
    if (paused) {
      await addPostAnyway(paused.id, quoteOf(line));
      tellSoon(paused);
    }
    const lines = await recentLines(room.id, now);
    const first = firstAskOf(line, lines);
    const repeated = first
      ? await keepIncident(room, {
          signal: 'question_repeated',
          subjectKey: first.messageId ?? `${first.thread}@${first.at}`,
          thread: post.thread,
          quotes: [quoteOf(first), quoteOf(line)],
          agentPosts: [],
        })
      : null;
    if (repeated) tellSoon(repeated);
    return { paused, repeated };
  } catch (err) {
    logger.error(
      { err, roomId: room.id, messageId: post.messageId },
      'support: a post was made and its room could not be read for an incident',
    );
    return { paused: null, repeated: null };
  }
}
