import { eq } from 'drizzle-orm';
import {
  claimSessionMarker,
  dispatchChatTurn,
  pickTurnCredentialDevice,
  replaceSessionMarker,
  stampSessionMarkerOfWindow,
} from '../agent-sessions/index.js';
import { db } from '../db/client.js';
import { agentSessions } from '../db/schema.js';
import { conversations } from '../db/schema-conversations.js';
import { logger } from '../lib/logger.js';
import {
  cannotConfineSentence,
  createAgentSession,
  markSessionFailed,
  notDispatchedCause,
} from './conversation-agent.js';
import {
  CONVERSATION_AGENT_MARKER,
  type ConversationAgentMeta,
  type RoomReceiverTurn,
  readConversationAgentMeta,
} from './conversation-agent-meta.js';
import { channelReceiverOf, hasInFlightConversationAgentTurn } from './conversation-agent-read.js';

type SessionRow = typeof agentSessions.$inferSelect;

export const ROOM_RECEIVER_RUN_SOURCE = 'conversation.roomReceiver';

export type RoomReceiverStart =
  | { started: true; sessionId: string; resumed: boolean }
  | { started: false; reason: 'in-flight' | 'no-device' | 'not-dispatched'; detail: string };

export interface RoomReceiverEnd {
  sessionId: string;
  conversationId: string;
  receiver: RoomReceiverTurn;
  status: string;
  failureReason: string | null;
}

let ended: ((end: RoomReceiverEnd) => Promise<void>) | null = null;

export function provideRoomReceiverEnd(handle: (end: RoomReceiverEnd) => Promise<void>): void {
  ended = handle;
}

function markerOf(
  venue: ConversationAgentMeta['venue'],
  conversationId: string,
  principalUserId: string,
  receiver: RoomReceiverTurn,
): ConversationAgentMeta {
  const key = `receiver:${receiver.actions[0] ?? conversationId}`;
  return {
    venue,
    conversationId,
    windowId: key,
    deliveryKey: key,
    handleName: '',
    question: '',
    askedByLabel: null,
    asker: { userId: principalUserId, viaTokenId: null },
    door: 'agent-chat-completion',
    replies: { dedup: '', noDevice: '', failed: '' },
    claimedAt: null,
    deliveredAt: null,
    failure: null,
    staged: [],
    droppedBlocks: [],
    images: [],
    receiver,
  };
}

/**
 * One receiver session per channel (ISS-2111): `conversationId` is the channel's conversation, the one
 * every receiver turn of the room carries and `channelReceiverOf` resumes the session of, whichever
 * thread's message the turn places.
 */
async function sessionById(id: string): Promise<SessionRow | null> {
  const [row] = await db.select().from(agentSessions).where(eq(agentSessions.id, id)).limit(1);
  return row ?? null;
}

/** The channel's session takes this turn's marker in place of the last turn's, which was delivered. */
async function wakeReceiverSession(
  session: SessionRow,
  marker: ConversationAgentMeta,
): Promise<SessionRow> {
  const row = await replaceSessionMarker(session.id, CONVERSATION_AGENT_MARKER, marker);
  if (!row) throw new Error(`conversations: receiver session ${session.id} is gone`);
  return row;
}

export async function startRoomReceiverTurn(args: {
  conversationId: string;
  project: { id: string; slug: string };
  principalUserId: string;
  receiver: RoomReceiverTurn;
  message: string;
  credential: (sessionId: string, deviceId: string) => Promise<string>;
}): Promise<RoomReceiverStart> {
  const { conversationId, project } = args;
  if (await hasInFlightConversationAgentTurn(project.id, conversationId)) {
    return {
      started: false,
      reason: 'in-flight',
      detail: "a receiver turn of this room's channel runs",
    };
  }
  const deviceId = await pickTurnCredentialDevice(project.id);
  if (!deviceId) {
    return { started: false, reason: 'no-device', detail: 'no box of the project can run a turn' };
  }
  const [venue] = await db
    .select({
      adapter: conversations.adapter,
      externalId: conversations.externalId,
      shape: conversations.shape,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  if (!venue) throw new Error(`conversations: ${conversationId} is gone; nothing receives for it`);
  const marker = markerOf(
    { ...venue, projectId: project.id },
    conversationId,
    args.principalUserId,
    args.receiver,
  );
  const earlier = await channelReceiverOf(project.id, conversationId);
  // the channel's one session is woken in place for its next turn, whichever box takes it: the same row,
  // the same conversation, no new session and no chain of parents (ISS-2111, criterion 6)
  const kept = earlier ? await sessionById(earlier.sessionId) : null;
  const resumed = earlier !== null && earlier.deviceId === deviceId;
  const session = kept
    ? await wakeReceiverSession(kept, marker)
    : await createAgentSession({
        projectId: project.id,
        userId: args.principalUserId,
        title: 'Room receiver',
        runSource: ROOM_RECEIVER_RUN_SOURCE,
        marker,
        progressFacts: null,
      });
  try {
    await dispatchChatTurn({
      session,
      project,
      client: { deviceId, migrated: kept !== null && !resumed },
      message: args.message,
      preBuilt: true,
      credential: () => args.credential(session.id, deviceId),
      actor: { type: 'system' },
      checkout: { mode: 'none' },
      broadcastEvent: 'agent-session.created',
    });
  } catch (err) {
    const at = new Date().toISOString();
    const detail = cannotConfineSentence(err) ?? notDispatchedCause(err);
    logger.error(
      { err, sessionId: session.id, conversationId },
      'conversations: a room receiver turn did not reach its box',
    );
    await markSessionFailed(session, 'room-receiver', notDispatchedCause(err), {
      ...marker,
      claimedAt: at,
      deliveredAt: at,
      failure: detail,
    });
    return { started: false, reason: 'not-dispatched', detail };
  }
  return { started: true, sessionId: session.id, resumed };
}

export async function endRoomReceiverTurn(
  session: SessionRow,
  meta: ConversationAgentMeta & { receiver: RoomReceiverTurn },
): Promise<void> {
  const at = new Date().toISOString();
  if (!(await claimSessionMarker(session, CONVERSATION_AGENT_MARKER, { claimedAt: at }))) return;
  if (!ended) {
    throw new Error('conversations: a room receiver turn ended and no module takes its end');
  }
  await ended({
    sessionId: session.id,
    conversationId: meta.conversationId,
    receiver: meta.receiver,
    status: session.status,
    failureReason: session.failureReason,
  });
  // the end hands the channel its next turn on this same session, under a marker of its own: only the
  // marker of the turn that ended is stamped delivered
  await stampSessionMarkerOfWindow(
    session.id,
    CONVERSATION_AGENT_MARKER,
    meta.windowId,
    'deliveredAt',
    at,
  );
}

export async function roomReceiverOfSession(sessionId: string): Promise<RoomReceiverTurn | null> {
  const [row] = await db
    .select({ metadata: agentSessions.metadata })
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId))
    .limit(1);
  return (row && readConversationAgentMeta(row.metadata)?.receiver) ?? null;
}
