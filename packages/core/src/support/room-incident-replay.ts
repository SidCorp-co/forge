// A room's record read as the live path reads it (REQ-138 BC-5): it writes nothing and tells no one.

import type { RoomIncidentReplay, RoomIncidentReplayHit } from '@forge/contracts/room-incidents';
import { ROOM_INCIDENT_REPLAY_DAYS } from '@forge/contracts/room-incidents';
import {
  firstAskOf,
  memberSignalOf,
  REPEAT_WINDOW_MS,
  type RoomLine,
} from './room-incident-read.js';
import { botWriters, linesOf, quoteOf } from './room-incident-store.js';
import { type IncidentOutcome, refuseIncident } from './room-incident-word.js';
import { roomsOfProject } from './store.js';

export function hitsIn(lines: readonly RoomLine[], from: Date): RoomIncidentReplayHit[] {
  const hits: RoomIncidentReplayHit[] = [];
  const asked = new Map<string, RoomIncidentReplayHit>();
  for (const line of lines) {
    if (new Date(line.at) < from) continue;
    if (line.who === 'member') {
      const signal = memberSignalOf(line.text, line.addressed);
      if (signal) hits.push({ signal, at: line.at, thread: line.thread, quotes: [quoteOf(line)] });
      continue;
    }
    const first = firstAskOf(line, lines);
    if (!first) continue;
    const key = first.messageId ?? `${first.thread}@${first.at}`;
    const held = asked.get(key);
    if (held) {
      held.quotes.push(quoteOf(line));
      continue;
    }
    const hit: RoomIncidentReplayHit = {
      signal: 'question_repeated',
      at: line.at,
      thread: line.thread,
      quotes: [quoteOf(first), quoteOf(line)],
    };
    asked.set(key, hit);
    hits.push(hit);
  }
  return hits;
}

export async function replayRoom(
  projectId: string,
  window: { rid: string; from: Date; to: Date },
): Promise<IncidentOutcome<RoomIncidentReplay>> {
  const { rid, from, to } = window;
  const days = (to.getTime() - from.getTime()) / 86_400_000;
  if (days <= 0 || days > ROOM_INCIDENT_REPLAY_DAYS) {
    return refuseIncident(
      'ROOM_INCIDENT_REPLAY_WINDOW',
      '/to',
      `a replay reads from \`from\` up to \`to\`, at most ${ROOM_INCIDENT_REPLAY_DAYS} days; ${from.toISOString()} to ${to.toISOString()} is ${days.toFixed(1)}`,
    );
  }
  const rooms = (await roomsOfProject(projectId)).filter((r) => r.rid === rid);
  const [room] = rooms;
  if (!room) {
    return refuseIncident(
      'ROOM_INCIDENT_ROOM_UNKNOWN',
      '/rid',
      `${rid} is no room a binding of this project names`,
    );
  }
  const isBot = await botWriters(room);
  const lines = (
    await linesOf(
      rooms.map((r) => r.id),
      new Date(from.getTime() - REPEAT_WINDOW_MS),
      to,
    )
  ).filter((l) => l.who === 'agent' || !isBot(l.authorKey, l.author));
  const read = lines.filter((l) => new Date(l.at) >= from);
  return {
    ok: true,
    value: {
      rid,
      from: from.toISOString(),
      to: to.toISOString(),
      read: {
        members: read.filter((l) => l.who === 'member').length,
        agent: read.filter((l) => l.who === 'agent').length,
      },
      hits: hitsIn(lines, from),
    },
  };
}
