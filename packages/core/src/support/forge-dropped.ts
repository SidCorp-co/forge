// A room session whose forge server dropped mid-session ends its turn (`[MCP_DISCONNECTED]`, cause
// `agent_forge_disconnected`, ISS-1665), and core's failed-turn retry hands the waiting messages to a
// fresh session that usually connects and answers. That retry succeeding is no reason to say nothing:
// the project's technical channel is told of the drop under its name, once while the room waits
// (`last-resort.ts:tellRoomNotice` claims it), the way it is told of any other failed turn. The room's
// people are told nothing.

import { tellRoomNotice } from './last-resort.js';
import type { SessionRow } from './room-session.js';
import type { RoomRow } from './store.js';

/** The cause a session ended on when its forge server dropped. */
export const FORGE_DROPPED_CAUSE = 'agent_forge_disconnected';

export const endedOnForgeDrop = (row: Pick<SessionRow, 'failureReason'>): boolean =>
  row.failureReason === FORGE_DROPPED_CAUSE;

/** Tell the technical channel that `row` lost its forge server; false where it did not. */
export async function tellForgeDropped(
  room: RoomRow,
  row: Pick<SessionRow, 'failureReason'>,
): Promise<boolean> {
  if (!endedOnForgeDrop(row)) return false;
  const said = await tellRoomNotice(
    room,
    'turn_failed',
    `its assistant lost its forge connection mid-session (${FORGE_DROPPED_CAUSE}), and a fresh session takes the waiting messages`,
  );
  return said.posted;
}
