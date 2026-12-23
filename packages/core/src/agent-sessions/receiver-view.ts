import { CONVERSATION_AGENT_MARKER } from '@forge/contracts/agent-sessions';

/** One turn of a receiver session as a person reads it: when it was created and how long it worked. */
export interface ReceiverTurnView {
  at: string;
  /** Created to delivered; null while the turn works, or when it never reached delivery. */
  workingMs: number | null;
}

/**
 * What Agents reads of a room's receiver session: one row for the channel, its turns under it. A turn's
 * time is its own working time, created to delivered, and never the session's lifetime to idle close.
 */
export interface ReceiverView {
  conversationId: string;
  turns: number;
  /** The newest turn is still working. */
  working: boolean;
  lastTurn: ReceiverTurnView | null;
  /** The newest turns, oldest first. */
  turnLog: ReceiverTurnView[];
}

interface RawTurn {
  at?: unknown;
  endedAt?: unknown;
}

const isText = (v: unknown): v is string => typeof v === 'string';

/** The view of a session's metadata; null for a session that is no room receiver. */
export function receiverViewOf(metadata: unknown): ReceiverView | null {
  const marker = (metadata as Record<string, unknown> | null)?.[CONVERSATION_AGENT_MARKER] as
    | { conversationId?: unknown; receiver?: { sent?: { turns?: unknown }; log?: unknown } }
    | undefined;
  const receiver = marker?.receiver;
  if (!receiver || !isText(marker?.conversationId)) return null;
  const raw = (Array.isArray(receiver.log) ? receiver.log : []) as RawTurn[];
  const log = raw.filter((t): t is { at: string; endedAt?: unknown } => isText(t?.at));
  const turnLog = log.map((t): ReceiverTurnView => {
    const ms = isText(t.endedAt) ? Date.parse(t.endedAt) - Date.parse(t.at) : Number.NaN;
    return { at: t.at, workingMs: Number.isFinite(ms) ? Math.max(0, ms) : null };
  });
  const last = log.at(-1);
  const sent = typeof receiver.sent?.turns === 'number' ? receiver.sent.turns : 0;
  return {
    conversationId: marker.conversationId,
    turns: Math.max(sent, turnLog.length),
    working: last !== undefined && !isText(last.endedAt),
    lastTurn: turnLog.at(-1) ?? null,
    turnLog,
  };
}
