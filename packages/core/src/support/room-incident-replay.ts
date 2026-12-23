// A room's lines and the incidents an agent recorded over them (REQ-138 BC-5): it writes nothing, tells no one.

import type { RoomIncidentReplay } from '@forge/contracts/room-incidents';
import { ROOM_INCIDENT_REPLAY_DAYS } from '@forge/contracts/room-incidents';
import { botWriters, incidentsSince, incidentView, linesOf } from './room-incident-store.js';
import { type IncidentOutcome, refuseIncident } from './room-incident-word.js';
import { roomsOfProject } from './store.js';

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
      from,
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
      hits: (
        await incidentsSince(
          rooms.map((r) => r.id),
          from,
        )
      )
        .map(incidentView)
        .flatMap((v) => {
          const at = v.quotes.at(-1)?.at;
          return at && new Date(at) >= from && new Date(at) < to
            ? [{ signal: v.signal, at, thread: v.thread, quotes: v.quotes }]
            : [];
        }),
      lines: read.map((l) => ({
        who: l.who,
        messageId: l.messageId,
        thread: l.thread,
        author: l.author,
        text: l.text,
        at: l.at,
      })),
    },
  };
}
