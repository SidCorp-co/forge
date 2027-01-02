import { CONTENT_LANGUAGE_KEY, type ContentLanguageView } from '@forge/contracts/content-language';
import { and, eq, sql } from 'drizzle-orm';
import {
  claimSessionMarker,
  dispatchChatTurn,
  pickTurnCredentialDevice,
  replaceSessionMarker,
  setReceiverTurnLog,
  stampSessionMarkerOfWindow,
  transitionSessions,
} from '../agent-sessions/index.js';
import { db } from '../db/client.js';
import { agentSessions } from '../db/schema.js';
import { conversations } from '../db/schema-conversations.js';
import { heartbeatBeatSql } from '../db/session-vocabulary.js';
import { getLoopThresholds } from '../jobs/index.js';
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
  RECEIVER_TURN_LOG_MAX,
  type RoomReceiverTurn,
  readConversationAgentMeta,
} from './conversation-agent-meta.js';
import {
  channelReceiverRecordOf,
  hasInFlightConversationAgentTurn,
} from './conversation-agent-read.js';
import { receiverResumes } from './receiver-resume.js';

type SessionRow = typeof agentSessions.$inferSelect;

export const ROOM_RECEIVER_RUN_SOURCE = 'conversation.roomReceiver';

// core cannot see a compaction the live feed lost: this count bounds how long one goes unanswered; the snapshot it brings is bounded (receiver-turn.ts), so the backstop never costs a whole prompt
export const SNAPSHOT_EVERY_TURNS = 20;

export interface ReceiverPlan {
  guide: boolean;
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

export function receiverLanguageToTell(
  plan: ReceiverPlan,
  kept: Pick<SessionRow, 'metadata'> | null,
  language: ContentLanguageView,
): ContentLanguageView | null {
  const held = (kept?.metadata as Record<string, unknown> | null)?.[CONTENT_LANGUAGE_KEY];
  return plan.guide || !held ? language : null;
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
  failureDetail: string | null;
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

/**
 * A receiver session still marked running whose beat is older than the reaper's bound holds no box: it is
 * ended as the reaper ends it, so the next turn resumes it instead of being refused beside a dead one (ISS-2190).
 */
async function endSilentReceiver(sessionId: string): Promise<void> {
  const floor = new Date(Date.now() - getLoopThresholds().heartbeatMs);
  const silent = sql`${heartbeatBeatSql(sql`${agentSessions}`)} < ${floor.toISOString()}`;
  await transitionSessions(db, {
    to: 'failed',
    from: 'running',
    where: and(eq(agentSessions.id, sessionId), silent),
    set: { failureReason: 'heartbeat_timeout', updatedAt: new Date() },
    reason: 'heartbeat_timeout',
    actor: { type: 'sweeper' },
    source: 'room-receiver',
  });
}

export async function startRoomReceiverTurn(args: {
  conversationId: string;
  project: { id: string; slug: string };
  principalUserId: string;
  receiver: RoomReceiverTurn;
  language: ContentLanguageView;
  message: (
    plan: ReceiverPlan,
    language: ContentLanguageView | null,
  ) => Promise<{ text: string; threads: string[] }>;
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
  const earlier = await channelReceiverRecordOf(project.id, conversationId);
  if (earlier) await endSilentReceiver(earlier.sessionId);
  const kept = earlier ? await sessionById(earlier.sessionId) : null;
  const resumed = receiverResumes(earlier, deviceId);
  const prior = kept ? (readConversationAgentMeta(kept.metadata)?.receiver ?? null) : null;
  const builtAt = new Date().toISOString();
  const plan = receiverPlanOf(prior, resumed, kept === null);
  const told = receiverLanguageToTell(plan, kept, args.language);
  const { text, threads } = await args.message(plan, told);
  const marker = markerOf(
    { ...venue, projectId: project.id },
    conversationId,
    args.principalUserId,
    {
      ...args.receiver,
      log: [...(prior?.log ?? []), { at: builtAt, endedAt: null }].slice(-RECEIVER_TURN_LOG_MAX),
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
      ...(told ? { told: { language: told, context: 'artifact' as const } } : {}),
      credential: () => args.credential(session.id, deviceId),
      actor: { type: 'system' },
      checkout: { mode: 'none' },
      broadcastEvent: 'agent-session.created',
    });
  } catch (err) {
    const at = new Date().toISOString();
    const detail =
      cannotConfineSentence(err) ??
      `${notDispatchedCause(err)}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`;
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
    failureDetail: session.failureDetail,
  });
  await stampSessionMarkerOfWindow(
    session.id,
    CONVERSATION_AGENT_MARKER,
    meta.windowId,
    'deliveredAt',
    at,
  );
  const log = meta.receiver.log ?? [];
  const last = log.at(-1);
  if (last && last.endedAt === null) {
    await setReceiverTurnLog(session.id, CONVERSATION_AGENT_MARKER, [
      ...log.slice(0, -1),
      { ...last, endedAt: at },
    ]);
  }
}

export async function roomReceiverOfSession(sessionId: string): Promise<RoomReceiverTurn | null> {
  const [row] = await db
    .select({ metadata: agentSessions.metadata })
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId))
    .limit(1);
  return (row && readConversationAgentMeta(row.metadata)?.receiver) ?? null;
}
