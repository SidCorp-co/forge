import { boxSessionOfToken } from '../agent-sessions/index.js';
import { roomReceiverOfSession } from '../conversations/index.js';
import { fencedProjectIds } from '../credentials/pat-scope.js';
import { fenceReaches } from '../credentials/token-fence.js';
import type { Outcome } from './outcome.js';
import { type ReactActInput, reactAct } from './react-act.js';
import { type RoomRow, roomById } from './store.js';
import { type TreeActInput, treeAct } from './tree-act.js';

/** The room whose channel a receiver turn places for: it acts in any thread of it (ISS-2111). */
interface ReceiverCaller {
  room: RoomRow;
}

export async function receiverOf(caller: {
  userId: string;
  tokenId: string | null | undefined;
  projectId: string;
}): Promise<ReceiverCaller | null> {
  const sessionId = caller.tokenId ? await boxSessionOfToken(caller.tokenId) : null;
  const turn = sessionId ? await roomReceiverOfSession(sessionId) : null;
  const room = turn ? await roomById(turn.roomId) : null;
  if (!turn || !room) return null;
  const its = room.principalUserId === caller.userId && room.projectId === caller.projectId;
  return its && fenceReaches(fencedProjectIds(), caller.projectId) ? { room } : null;
}

/**
 * A receiver's acts: the tree's doors, and a reaction it sets when the context asks for one. Core
 * reacts to nothing on arrival; whether a message gets one is the receiver's call (ISS-2111).
 */
/** A receiver turn's own act, answered here; null for any other caller or act, which the room session's path takes. */
export async function receiverActOf(
  caller: { userId: string; tokenId: string | null | undefined; projectId: string },
  input: { action: string },
): Promise<Outcome<unknown> | null> {
  if (input.action !== 'tree' && input.action !== 'react') return null;
  const receiver = await receiverOf(caller);
  return receiver ? receiverAct(receiver, input as TreeActInput | ReactActInput) : null;
}

export async function receiverAct(
  receiver: ReceiverCaller,
  input: TreeActInput | ReactActInput,
): Promise<Outcome<unknown>> {
  return input.action === 'react' ? reactAct(receiver.room, input) : treeAct(receiver.room, input);
}
