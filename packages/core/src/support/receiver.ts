import { fencedSessionCredential } from '../agent-sessions/index.js';
import { type RoomReceiverEnd, startRoomReceiverTurn } from '../conversations/index.js';
import { db } from '../db/client.js';
import { forgeReads } from '../integrations/index.js';
import { logger } from '../lib/logger.js';
import { deliverWaiting, SUPPORT_SESSION_GRANT } from './dispatch.js';
import { wakeMasters } from './master-voice.js';
import {
  claimForReceiver,
  moveReceived,
  pendingConversations,
  receiverMarkOf,
  receiverOverdue,
  receivingRows,
} from './receiver-state.js';
import { receiverTurnText } from './receiver-turn.js';
import { type ActionRow, insertAction, type RoomRow, roomById } from './store.js';
import { treeFactsOf } from './tree-facts.js';

export const RECEIVER_TRIES = 2;
export const RECEIVER_WAIT_MS = 3 * 60_000;
export const RECEIVER_FAILED_TOOL = 'receiver_failed';

const keyOf = (r: ActionRow) => `${r.conversationId}|${r.externalId}`;

async function placedAmong(rows: readonly ActionRow[]): Promise<Set<string>> {
  const facts = await treeFactsOf(
    rows.flatMap((r) =>
      r.conversationId && r.externalId
        ? [{ conversation: r.conversationId, external: r.externalId }]
        : [],
    ),
  );
  return new Set(rows.filter((r) => facts.get(keyOf(r))?.placed).map((r) => r.id));
}

const voicedProjectsOf = (r: ActionRow): string[] =>
  (r.output as { voiced?: { projects?: string[] } } | null)?.voiced?.projects ?? [];

const isVoicedRow = (r: ActionRow): boolean =>
  Boolean((r.output as { voiced?: unknown } | null)?.voiced);

async function handOn(
  room: RoomRow,
  rows: readonly ActionRow[],
  as: { state: 'placed' } | { state: 'failed'; cause: string },
): Promise<void> {
  const moved = await db.transaction(async (tx) => {
    const taken = await moveReceived(
      tx,
      rows.map((r) => r.id),
      as,
    );
    for (const r of taken) await wakeMasters(tx, voicedProjectsOf(r), r.id);
    return taken;
  });
  const [first] = moved;
  if (!first) return;
  if (as.state === 'failed') {
    logger.error(
      { roomId: room.id, thread: first.thread, messages: moved.length, cause: as.cause },
      'support: the receiver placed nothing for a room message; it is handed on unplaced',
    );
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: first.conversationId,
      thread: first.thread,
      kind: 'refused',
      actorKind: 'core',
      tool: RECEIVER_FAILED_TOOL,
      input: { messages: moved.map((r) => r.id) },
      output: { code: 'RECEIVER_FAILED', cause: as.cause, posted: false },
    });
  }
  if (moved.some((r) => !isVoicedRow(r))) await deliverWaiting(room.id);
}

export async function receiveThread(roomId: string, conversationId: string): Promise<void> {
  const room = await roomById(roomId);
  if (!room) return;
  const rows = await claimForReceiver(conversationId);
  const [first] = rows;
  if (!first) return;
  const placed = await placedAmong(rows);
  await handOn(
    room,
    rows.filter((r) => placed.has(r.id)),
    { state: 'placed' },
  );
  const owed = rows.filter((r) => !placed.has(r.id));
  if (owed.length === 0) return;
  let failed: string | null = null;
  try {
    const [project] = await forgeReads().projectsByIds([room.projectId]);
    if (!project) throw new Error(`support: room ${room.id}'s project ${room.projectId} is gone`);
    const started = await startRoomReceiverTurn({
      conversationId,
      project: { id: project.id, slug: project.slug },
      principalUserId: room.principalUserId,
      receiver: { roomId: room.id, thread: first.thread, actions: owed.map((r) => r.id) },
      message: await receiverTurnText(room, conversationId, owed),
      credential: (sessionId, deviceId) =>
        fencedSessionCredential({
          sessionId,
          deviceId,
          userId: room.principalUserId,
          projectId: room.projectId,
          permissions: SUPPORT_SESSION_GRANT,
        }),
    });
    if (!started.started) failed = `${started.reason}: ${started.detail}`;
  } catch (err) {
    logger.error({ err, roomId, conversationId }, 'support: a receiver turn could not start');
    failed = `the receiver turn could not start: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (failed) await handOn(room, owed, { state: 'failed', cause: failed });
}

export async function onReceiverEnded(end: RoomReceiverEnd): Promise<void> {
  const room = await roomById(end.receiver.roomId);
  if (!room) return;
  const rows = await receivingRows(end.receiver.actions);
  const placed = await placedAmong(rows);
  await handOn(
    room,
    rows.filter((r) => placed.has(r.id)),
    { state: 'placed' },
  );
  const cause =
    end.status === 'completed'
      ? 'the receiver ended its turn with the message unplaced'
      : `the receiver turn ended ${end.status}${end.failureReason ? ` (${end.failureReason})` : ''}`;
  const left = rows.filter((r) => !placed.has(r.id));
  const spent = (r: ActionRow) => (receiverMarkOf(r.output)?.attempt ?? 0) >= RECEIVER_TRIES;
  await handOn(room, left.filter(spent), { state: 'failed', cause });
  const again = left.filter((r) => !spent(r)).map((r) => r.id);
  if (again.length > 0) {
    await db.transaction((tx) => moveReceived(tx, again, { state: 'pending', cause }));
  }
  await receiveThread(room.id, end.conversationId);
}

export async function receiveOwed(now: Date = new Date()): Promise<void> {
  const late = await receiverOverdue(new Date(now.getTime() - RECEIVER_WAIT_MS));
  for (const roomId of new Set(late.map((r) => r.roomId))) {
    const room = await roomById(roomId);
    if (!room) continue;
    const ofRoom = late.filter((r) => r.roomId === roomId);
    for (const thread of new Set(ofRoom.map((r) => r.thread))) {
      await handOn(
        room,
        ofRoom.filter((r) => r.thread === thread),
        {
          state: 'failed',
          cause: `no receiver turn ended within ${RECEIVER_WAIT_MS / 60_000} min`,
        },
      );
    }
  }
  for (const { roomId, conversation } of await pendingConversations()) {
    await receiveThread(roomId, conversation).catch((err) =>
      logger.error({ err, roomId, conversation }, 'support: a waiting message was not received'),
    );
  }
}
