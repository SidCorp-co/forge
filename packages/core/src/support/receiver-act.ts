import { boxSessionOfToken } from '../agent-sessions/index.js';
import { roomReceiverOfSession } from '../conversations/index.js';
import { fencedProjectIds } from '../credentials/pat-scope.js';
import { fenceReaches } from '../credentials/token-fence.js';
import { no, type Outcome } from './outcome.js';
import { type RoomRow, roomById } from './store.js';
import { type TreeActInput, treeAct } from './tree-act.js';

interface ReceiverCaller {
  room: RoomRow;
  thread: string;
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
  return its && fenceReaches(fencedProjectIds(), caller.projectId)
    ? { room, thread: turn.thread }
    : null;
}

export async function receiverAct(
  receiver: ReceiverCaller,
  input: TreeActInput,
): Promise<Outcome<unknown>> {
  if (input.thread !== receiver.thread) {
    return no(
      'SUPPORT_REFUSED',
      '/thread',
      `this receiver turn places the messages of thread ${receiver.thread}, not ${input.thread}: name the thread of its receiver line`,
    );
  }
  return treeAct(receiver.room, input);
}
