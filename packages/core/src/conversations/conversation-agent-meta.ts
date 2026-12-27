// What a session carries in its metadata when its answer belongs to a conversation, and the one
// reader of it. Light on purpose: the question origin and the thread marks read it without loading
// the turn machinery.

import {
  CONVERSATION_AGENT_MARKER,
  readSessionAsker,
  type SessionAsker,
} from '@forge/contracts/agent-sessions';
import type { MemberLens } from '../db/schema.js';
import { type DroppedBlock, type StagedBlock, stagedBlocksOf } from '../lib/staged-block.js';
import type { ConversationVenue } from './ports.js';
import type { ConversationImage } from './store.js';

export { CONVERSATION_AGENT_MARKER };

/**
 * The source core writes on the run a room turn's session is opened under
 * (`conversation-agent.ts:createAgentSession`), once, where no session can write it: whether a
 * session answers a room is read from here, never from the session's own metadata (REQ-30 BC-4).
 */
export const CONVERSATION_AGENT_RUN_SOURCE = 'conversation.agentTurn';

/** What the venue is shown when this lane has no model answer to give it. */
interface ConversationAgentReplies {
  /** A turn is already running in this room. */
  dedup: string;
  /** No device could take it. */
  noDevice: string;
  /** It ran and produced nothing this venue can be shown. */
  failed: string;
}

export interface ConversationAgentTurnArgs {
  venue: ConversationVenue;
  /** The room, its window, and the stable key this window's one delivery answers. */
  conversationId: string;
  windowId: string;
  deliveryKey: string;
  project: { id: string; slug: string };
  /** The handle answering here — whose voice the code-authored sentences speak in. */
  handleName: string;
  /** Everything the window collected, as one body. */
  question: string;
  askedByLabel?: string | null | undefined;
  /** The person whose message this turn answers; the session runs as them (ISS-17). */
  asker: SessionAsker;
  persona: string;
  conversationContext?: string | null | undefined;
  /** The page beside the chat with the record it is about, as core loaded it (REQ-30 BC-6); null on none. */
  pageContext?: Record<string, unknown> | null | undefined;
  /** Where the reply is screened when it comes back. */
  door: 'agent-chat-completion' | 'web-agent-completion';
  replies: ConversationAgentReplies;
  /** The chat voice this session's cold-start preamble is pinned to. */
  forceLenses?: readonly MemberLens[] | null | undefined;
  /**
   * The pictures the window's messages carry. A box reads its own session's
   * attachments and nothing of the room's, so each one is copied onto this
   * turn's session before the turn is dispatched (ISS-1146).
   */
  images?: readonly ConversationImage[] | undefined;
}

export type ConversationAgentTurnResult =
  | { started: true; sessionId: string }
  | {
      started: false;
      reason:
        | 'deduped'
        | 'no-device'
        | 'runner-outdated'
        | 'dispatch-failed'
        | 'attachment-unreadable'
        | 'authority-refused'
        | 'box-cannot-confine';
      /** The file the turn could not carry, for a refusal that names it. */
      file?: string;
      /**
       * On `authority-refused` and `box-cannot-confine`: why, in the words the room is shown — the
       * latter names the box and what it lacks.
       */
      message?: string;
    };

/** One rule the reply screen held a session's reply on, as the screen named it. */
export interface HeldRefusal {
  rule: string;
  why: string;
  quote: string | null;
  /** The rule, as one plain sentence. */
  shape: string;
  /** The rule could not run, and why (`RuleBreak.unchecked`): the reply broke nothing it checked. */
  unchecked?: string;
}

/**
 * A reply the session wrote and the door's screen would not pass: kept, not lost, so the asker can
 * still read it and the session page names the rules that held it.
 */
export interface HeldReply {
  at: string;
  text: string;
  refusals: HeldRefusal[];
  /** The blocks the session drew for this reply: held with it, never posted into the room. */
  blocks: StagedBlock[];
}

/**
 * Why the screen held a reply, as one plain sentence per rule it broke, and one per check that could
 * not run: a check that never ran is a failure on Forge's side, never read as a rule the reply broke
 * (REQ-30 BC-9).
 */
export function heldBecause(refusals: readonly HeldRefusal[]): string {
  const rules = [...new Map(refusals.map((r) => [r.rule, r])).values()];
  if (rules.length === 0) return 'The reply check held it without naming a rule.';
  return rules
    .map((r) =>
      r.unchecked
        ? `The ${r.rule} check could not run, because ${r.unchecked}; this failed on Forge's side and is not about the reply.`
        : `It broke the rule "${r.shape}" (${r.rule}).`,
    )
    .join(' ');
}

export interface ReceiverSent {
  at: string;
  turns: number;
  threads: string[];
}

export interface ReceiverTurnLog {
  at: string;
  endedAt: string | null;
}

export const RECEIVER_TURN_LOG_MAX = 50;

export interface RoomReceiverTurn {
  roomId: string;
  actions: string[];
  sent?: ReceiverSent;
  compactedAt?: string;
  log?: ReceiverTurnLog[];
}

function logOf(raw: unknown): ReceiverTurnLog[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const log = raw.flatMap((e): ReceiverTurnLog[] => {
    const t = e as Partial<ReceiverTurnLog> | null;
    if (!t || !str(t.at)) return [];
    return [{ at: t.at, endedAt: str(t.endedAt) ? t.endedAt : null }];
  });
  return log.length > 0 ? log : undefined;
}

function sentOf(raw: unknown): ReceiverSent | undefined {
  const s = raw as Partial<ReceiverSent> | null | undefined;
  if (!s || !str(s.at) || typeof s.turns !== 'number' || !Array.isArray(s.threads))
    return undefined;
  return { at: s.at, turns: s.turns, threads: s.threads.filter(str) };
}

function receiverOf(raw: unknown): RoomReceiverTurn | undefined {
  const r = raw as Partial<RoomReceiverTurn> | null | undefined;
  if (!r || !str(r.roomId) || !Array.isArray(r.actions)) return undefined;
  const sent = sentOf(r.sent);
  const log = logOf(r.log);
  return {
    roomId: r.roomId,
    actions: r.actions.filter(str),
    ...(sent ? { sent } : {}),
    ...(log ? { log } : {}),
    ...(str(r.compactedAt) ? { compactedAt: r.compactedAt } : {}),
  };
}

/** What a session carries about the conversation turn it is answering. */
export interface ConversationAgentMeta {
  venue: ConversationVenue;
  conversationId: string;
  windowId: string;
  deliveryKey: string;
  handleName: string;
  question: string;
  askedByLabel: string | null;
  /** Who asked: the person this session acts as, read again by a failover. */
  asker: SessionAsker | null;
  door: 'agent-chat-completion' | 'web-agent-completion';
  replies: ConversationAgentReplies;
  /**
   * When the bridge took this turn's delivery, which is NOT when it was delivered.
   */
  claimedAt: string | null;
  deliveredAt: string | null;
  /** Which failure the venue was told about, stamped by the bridge; null while none. */
  failure: string | null;
  failover?: { attempt: number; triedDeviceIds: string[] } | undefined;
  /** The reply the screen held, where it held one; stamped by the bridge. */
  held?: HeldReply | undefined;
  /**
   * The blocks the session posted over REST, waiting on its reply: posted above it if it passes,
   * kept with it if it is held (`reports/routes.ts`, `conversation-agent-stage.ts`).
   */
  staged: StagedBlock[];
  /** Blocks the session drew that nobody will see, and why; stamped by the bridge. */
  droppedBlocks: DroppedBlock[];
  /** The pictures the turn carried, so a failover copies them onto its retry session too. */
  images: ConversationImage[];
  receiver?: RoomReceiverTurn | undefined;
}

function imagesOf(raw: unknown): ConversationImage[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (i): i is ConversationImage =>
      !!i && typeof i.name === 'string' && typeof i.mime === 'string' && typeof i.ref === 'string',
  );
}

const str = (v: unknown): v is string => typeof v === 'string';

function heldOf(raw: unknown): HeldReply | undefined {
  const h = raw as Partial<HeldReply> | null | undefined;
  if (!h || !str(h.at) || !str(h.text) || !Array.isArray(h.refusals)) return undefined;
  const refusals = h.refusals.filter(
    (r): r is HeldRefusal =>
      !!r &&
      str(r.rule) &&
      str(r.why) &&
      str(r.shape) &&
      (r.quote === null || str(r.quote)) &&
      (r.unchecked === undefined || str(r.unchecked)),
  );
  return { at: h.at, text: h.text, refusals, blocks: stagedBlocksOf(h.blocks) };
}

function droppedOf(raw: unknown): DroppedBlock[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (d): d is DroppedBlock =>
      !!d && str(d.kind) && str(d.why) && (d.runId === null || str(d.runId)),
  );
}

export function readConversationAgentMeta(metadata: unknown): ConversationAgentMeta | null {
  const raw = (metadata as Record<string, unknown> | null)?.[CONVERSATION_AGENT_MARKER];
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  const venue = m.venue as ConversationVenue | undefined;
  if (
    !venue ||
    typeof venue.adapter !== 'string' ||
    typeof venue.externalId !== 'string' ||
    typeof venue.projectId !== 'string' ||
    typeof m.conversationId !== 'string' ||
    typeof m.windowId !== 'string' ||
    typeof m.deliveryKey !== 'string'
  ) {
    return null;
  }
  const replies = (m.replies ?? {}) as Record<string, unknown>;
  const held = heldOf(m.held);
  const receiver = receiverOf(m.receiver);
  return {
    venue,
    conversationId: m.conversationId,
    windowId: m.windowId,
    deliveryKey: m.deliveryKey,
    handleName: typeof m.handleName === 'string' ? m.handleName : '',
    question: typeof m.question === 'string' ? m.question : '',
    askedByLabel: typeof m.askedByLabel === 'string' ? m.askedByLabel : null,
    asker: readSessionAsker(m.asker),
    door: m.door === 'web-agent-completion' ? 'web-agent-completion' : 'agent-chat-completion',
    replies: {
      dedup: typeof replies.dedup === 'string' ? replies.dedup : '',
      noDevice: typeof replies.noDevice === 'string' ? replies.noDevice : '',
      failed: typeof replies.failed === 'string' ? replies.failed : '',
    },
    claimedAt:
      typeof m.claimedAt === 'string'
        ? m.claimedAt
        : typeof m.deliveredAt === 'string'
          ? m.deliveredAt
          : null,
    deliveredAt: typeof m.deliveredAt === 'string' ? m.deliveredAt : null,
    failure: typeof m.failure === 'string' ? m.failure : null,
    ...(m.failover ? { failover: m.failover as ConversationAgentMeta['failover'] } : {}),
    ...(held ? { held } : {}),
    staged: stagedBlocksOf(m.staged),
    droppedBlocks: droppedOf(m.droppedBlocks),
    images: imagesOf(m.images),
    ...(receiver ? { receiver } : {}),
  };
}

/** The conversation turn a session's metadata marks; null where it ran none, `meta: null` where unreadable. */
export function markedConversationTurn(metadata: unknown) {
  const marked = (metadata as Record<string, unknown> | null)?.[CONVERSATION_AGENT_MARKER];
  return marked === undefined || marked === null
    ? null
    : { meta: readConversationAgentMeta(metadata) };
}
