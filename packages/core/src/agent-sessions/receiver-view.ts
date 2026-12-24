import { CONVERSATION_AGENT_MARKER } from '@forge/contracts/agent-sessions';

/** One turn of a receiver session as a person reads it: when it was created and how long it worked. */
export interface ReceiverTurnView {
  at: string;
  workingMs: number | null;
}

export interface ReceiverView {
  conversationId: string;
  roomId: string;
  turns: number;
  earlier: number;
  working: boolean;
  lastTurn: ReceiverTurnView | null;
  turnLog: ReceiverTurnView[];
}

interface RawTurn {
  at?: unknown;
  endedAt?: unknown;
}

const isText = (v: unknown): v is string => typeof v === 'string';

export function receiverViewOf(
  metadata: unknown,
  channel: { sessions: number; turns: number } | undefined = undefined,
): ReceiverView | null {
  const marker = (metadata as Record<string, unknown> | null)?.[CONVERSATION_AGENT_MARKER] as
    | {
        conversationId?: unknown;
        receiver?: { roomId?: unknown; sent?: { turns?: unknown }; log?: unknown };
      }
    | undefined;
  const receiver = marker?.receiver;
  if (!receiver || !isText(marker?.conversationId) || !isText(receiver.roomId)) return null;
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
    roomId: receiver.roomId,
    turns: Math.max(sent, turnLog.length, channel?.turns ?? 0),
    earlier: Math.max(0, (channel?.sessions ?? 1) - 1),
    working: last !== undefined && !isText(last.endedAt),
    lastTurn: turnLog.at(-1) ?? null,
    turnLog,
  };
}
