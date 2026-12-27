import { droppedUnansweredOf } from './dropped-unanswered.js';
import { unhandledMessagesOf, unrunRoomChecksOf } from './room-reads.js';

/** A room's messages not taken or dropped (ISS-1046, ISS-1417) and unrun reads (ISS-2283). */
export async function unhandledRoomMessagesOwed(projectId: string) {
  const since = new Date(Date.now() - 24 * 60 * 60_000);
  return [
    ...(await unhandledMessagesOf(projectId, since)),
    ...(await droppedUnansweredOf(projectId, since)),
    ...(await unrunRoomChecksOf(projectId, since)),
  ];
}
