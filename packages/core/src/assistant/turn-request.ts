import type { ConversationVenue, ScreenedMessage } from '../conversations/index.js';
import type { TurnAuthority, TurnCredential } from '../credentials/turn-credential.js';
import type { ChatStreamEvent } from '../integrations/llm/index.js';
import type { ContentBlock } from '../lib/agent-stream-parser.js';
import type { BlockStage, DroppedBlock, StagedBlock } from '../lib/staged-block.js';
import type { DoorId } from '../messaging/contract.js';
import type { ExternalChatTurnResult } from './external-chat.js';
import type { ChatToolset } from './tools/mcp-adapter.js';
import type { DocumentResolver } from './turn-documents.js';
import type { TurnFailureCause, TurnFailureCode } from './turn-failure.js';
import type { ImageResolver, TurnImage } from './vision.js';

export interface TurnInputs {
  tools?: ChatToolset | undefined;
  persona?: string | null;
  conversationContext?: string | null;
  pageContext?: Record<string, unknown> | null;
  images?: readonly TurnImage[] | undefined;
  recordImages?: readonly TurnImage[] | undefined;
  resolveImage?: ImageResolver | undefined;
  resolveDocument?: DocumentResolver | undefined;
}

export interface TurnHookContext {
  setPhase: (phase: string) => void;
  signal: AbortSignal;
  authority: TurnAuthority;
  principalUserId: string;
  credential: () => Promise<TurnCredential>;
  speakerUserId: string | null;
  conversationId: string;
  handleUserId: string | null;
  blockStage: BlockStage;
}

export interface SettledReply {
  text: string;
  screenReplaced: boolean;
  heldPart?: true;
}

export type TurnReply =
  | { send: false; reason: string; ended?: 'declined' | 'superseded' | 'not-dispatched' }
  | {
      send: false;
      reason: string;
      ended: 'failed';
      code: TurnFailureCode;
      cause: TurnFailureCause;
    }
  | {
      send: true;
      message: ScreenedMessage;
      screenReplaced: boolean;
      awaitsReply?: boolean;
      blocks?: readonly StagedBlock[];
    };

export interface ContinuedEntry {
  onTurnEvent?: ((event: ChatStreamEvent) => void) | undefined;
  onSettled?: ((settled: SettledReply) => void) | undefined;
  replyEntry?:
    | ((deliveredText: string) => { id: string; blocks: readonly ContentBlock[] | null })
    | undefined;
  close: () => Promise<void>;
}

export interface TurnBudget {
  partialAfterMs: number;
  ceilingMs: number;
}

export interface ConversationTurnRequest {
  venue: ConversationVenue;
  authority: TurnAuthority;
  speakerKey: string;
  speakerUserId?: string | null | undefined;
  handleUserId?: string | null | undefined;
  message: string;
  door: DoorId;
  questionAlreadyRecorded?: boolean;
  mayDecline?: boolean;
  sendMode?: 'reply' | 'tool' | undefined;
  fallbacks?: 'post' | 'silence' | undefined;
  addressee?: string | null | undefined;
  deliveryKey?: string;
  onBeforeDeliver?: () => Promise<boolean>;
  onTurnEvent?: ((event: ChatStreamEvent) => void) | undefined;
  onSettled?: ((settled: SettledReply) => void) | undefined;
  replyEntry?:
    | ((deliveredText: string) => { id: string; blocks: readonly ContentBlock[] | null })
    | undefined;
  recordsAsks?: boolean | undefined;
  handleName: string;
  prepare?: (ctx: TurnHookContext) => Promise<TurnInputs>;
  divertBeforeTurn?: (ctx: TurnHookContext) => Promise<TurnReply | null>;
  divertAfterTurn?: (
    result: ExternalChatTurnResult,
    ctx: TurnHookContext,
  ) => Promise<TurnReply | null>;
  /** A stop from outside is not a timeout or a crash: no apology in the thread. */
  externalStop?: AbortSignal | undefined;
  dispose?: () => Promise<void>;
  continueEntry?: (() => ContinuedEntry) | undefined;
  budget?: Partial<TurnBudget> | undefined;
  log?: Record<string, unknown>;
}

export type TurnOutcome =
  (
    | { kind: 'delivered'; messageId: string | null; continuation?: ContinuedRest }
    | { kind: 'stopped'; reason: string }
    | { kind: 'superseded'; reason: string }
    | { kind: 'diverted'; reason: string }
    | { kind: 'declined'; reason: string }
    | { kind: 'not-dispatched'; reason: string }
    | { kind: 'failed'; code: TurnFailureCode; reason: string; cause: TurnFailureCause }
    /** `reason` is read by every reader of the conversation: a fixed sentence keyed by `code`; the transport's error goes to logs only. */
    | { kind: 'undeliverable'; code: typeof REPLY_NOT_DELIVERED; reason: string; reply: string }
  ) & {
    droppedBlocks?: readonly DroppedBlock[];
  };

export interface ContinuedRest {
  rest: Promise<TurnOutcome>;
  until: Date;
}

export const REPLY_NOT_DELIVERED = 'REPLY_NOT_DELIVERED';
export const REPLY_NOT_DELIVERED_REASON = 'the reply could not be pushed to this conversation';
