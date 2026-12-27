import type { HistoryFailure } from '../integrations/rocketchat/index.js';
import { logger } from '../lib/logger.js';
import { type CheckFailure, refusedByChat } from './backfill-failure.js';
import { raiseRoomAlarm } from './room-alarm.js';

export interface UnreadRoom {
  projectId: string;
  connectionId: string;
  rid: string;
}

export const UNREACHABLE_READS = 2;

const streaks = new Map<string, number>();
const keyOf = (room: UnreadRoom) => `${room.projectId}:${room.connectionId}:${room.rid}`;

export function noteReadRoom(room: UnreadRoom): void {
  streaks.delete(keyOf(room));
}

export async function noteUnreadRoom(
  room: UnreadRoom,
  failure: HistoryFailure,
  why: CheckFailure = refusedByChat(failure.refusals),
  now: Date = new Date(),
): Promise<void> {
  const streak = (streaks.get(keyOf(room)) ?? 0) + 1;
  streaks.set(keyOf(room), streak);
  logger.error(
    { ...room, kind: failure.kind, answered: why.answered, streak },
    'support: a bound room could not be read; messages there reach nobody',
  );
  if (failure.kind === 'unreachable' && streak < UNREACHABLE_READS) return;
  // one cause of the whole connection is one notice, not one per room
  const connectionWide = failure.kind === 'credential' || failure.kind === 'unreachable';
  const scope = connectionWide ? room.connectionId : `${room.connectionId}:${room.rid}`;
  await raiseRoomAlarm({
    projectId: room.projectId,
    kind: 'room-unread',
    key: `${scope}:${failure.kind}:${now.toISOString().slice(0, 10)}`,
    title: `A chat room cannot be read: ${room.rid}`,
    lines: [
      `Forge cannot read the Rocket.Chat room ${room.rid}${connectionWide ? ', nor any other room of that connection' : ''}. What happened: ${why.answered}.`,
      `To put it right: ${why.putRight}.`,
      'Until it is read, what people write there reaches no agent.',
    ],
    ask: 'Tell whoever can put it right, naming the room and what the chat server answered.',
  }).catch((err) =>
    logger.error(
      { err, ...room },
      'support: telling an unread room failed; tried at the next read',
    ),
  );
}
