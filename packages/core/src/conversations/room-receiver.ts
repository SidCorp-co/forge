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

/**
 * A session holds what its earlier turns carried, so a turn after the first sends only what changed.
 * A full snapshot goes on a session's first turn, on one that moved device, right after the live feed
 * reported a compaction, and every SNAPSHOT_EVERY_TURNS turns: core cannot see a compaction the feed
 * lost, so the count bounds how long a lost one can go unanswered.
 */
export const SNAPSHOT_EVERY_TURNS = 20;

export interface ReceiverPlan {
  /** The guide goes with this turn (a new session, or one that was compacted). */
  guide: boolean;
  /** Null: every thread in full. Else the session holds `threads` up to this instant. */
  since: string | null;
  threads: string[];
}

export function receiverPlanOf(
  prior: RoomReceiverTurn | null,
  resumed: boolean,
  fresh: boolean,
): ReceiverPlan {
  const sent = prior?.sent;
  if (fresh || !resumed) return { guide: true, since: null, threads: [] };
  if (prior?.compactedAt) return { guide: true, since: null, threads: [] };
  if (!sent || sent.turns >= SNAPSHOT_EVERY_TURNS)
    return { guide: false, since: null, threads: [] };
  return { guide: false, since: sent.at, threads: sent.threads };
}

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
 */
async function sessionById(id: string): Promise<SessionRow | null> {
  const [row] = await db.select().from(agentSessions).where(eq(agentSessions.id, id)).limit(1);
  return row ?? null;
}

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
  message: (plan: ReceiverPlan) => Promise<{ text: string; threads: string[] }>;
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
  const earlier = await channelReceiverOf(project.id, conversationId);
  const kept = earlier ? await sessionById(earlier.sessionId) : null;
  const resumed = earlier !== null && earlier.deviceId === deviceId;
  const prior = kept ? (readConversationAgentMeta(kept.metadata)?.receiver ?? null) : null;
  const builtAt = new Date().toISOString();
  const plan = receiverPlanOf(prior, resumed, kept === null);
  const { text, threads } = await args.message(plan);
  const marker = markerOf(
    { ...venue, projectId: project.id },
    conversationId,
    args.principalUserId,
    {
      ...args.receiver,
      sent: {
        at: builtAt,
        turns: plan.since === null ? 1 : (prior?.sent?.turns ?? 0) + 1,
        threads: [...new Set([...(plan.since === null ? [] : plan.threads), ...threads])],
      },
    },
  );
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
      message: text,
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
