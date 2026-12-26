/**
 * The completion bridge for a conversation turn a runner answered.
 *
 * ISS-727's bridge posted through Rocket.Chat's own REST client, re-read
 * Rocket.Chat's own bindings and spoke Rocket.Chat's own fallbacks. This one
 * holds a venue and asks that venue's transport, so the browser's socket and a
 * Rocket.Chat room are the same call. It runs NO synthesis turn: the session
 * already produced the final user-facing reply, so delivery screens it and
 * delivers it verbatim.
 */

import type { FailureCause } from '@forge/contracts/failure-causes';
import { resolveFailureCause } from '@forge/contracts/failure-causes';
import {
  claimSessionMarker,
  messageRoleToTurnRole,
  provideTerminalSessionBridge,
  readTranscript,
  setSessionMarkerField,
  stampSessionMarker,
} from '../agent-sessions/index.js';
import type { agentSessions } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { droppedAs, type StagedBlock } from '../lib/staged-block.js';
import { AGENT_READS, type AgentCall, agentReadsOf } from '../messaging/agent-reads.js';
import { refusalsOf } from '../messaging/contract.js';
import type { ProgressFacts, ToolResultEntry } from '../messaging/facts.js';
import { withRepairs } from '../messaging/repairs.js';
import { screenReplyAtDoor } from '../messaging/reply-screen.js';
import { redispatchConversationAgentTurn } from './conversation-agent-failover.js';
import { agentTurnFailure, agentTurnFailureText } from './conversation-agent-failure.js';
import {
  CONVERSATION_AGENT_MARKER,
  type ConversationAgentMeta,
  type HeldReply,
  heldBecause,
  readConversationAgentMeta,
} from './conversation-agent-meta.js';
import { agentTurnOfSession } from './conversation-agent-stage.js';
import { declinedTurn } from './decline.js';
import { codeAuthored, conversationTransport, type ScreenedMessage, screened } from './ports.js';
import { endRoomReceiverTurn } from './room-receiver.js';
import { recordDeliveredReply, recordSilence } from './transcript.js';
import { unplacedRefusal, windowPlacement } from './tree-completion.js';
import { oweHandedWindow } from './window-owed.js';

type SessionRow = typeof agentSessions.$inferSelect;

/**
 * What the venue is told: the screened reply with the blocks it releases, a notice that the screen
 * held the reply the session wrote (its blocks held with it), or — only where the session left no
 * reply at all — what its failure was: a crash, a timeout naming its limit, a box that cannot confine
 * a chat, and the door's own failure sentence only where its cause names none of them.
 */
type Outcome =
  | { kind: 'silent' }
  | { kind: 'answered'; message: ScreenedMessage; blocks: readonly StagedBlock[] }
  | { kind: 'held'; message: ScreenedMessage; held: HeldReply }
  | { kind: 'failed'; message: ScreenedMessage; failure: string };

function readProgressFacts(metadata: unknown): ProgressFacts | null {
  const pf = (metadata as Record<string, unknown> | null)?.progressFacts;
  if (!pf || typeof pf !== 'object') return null;
  const p = pf as Record<string, unknown>;
  const keys = ['shipped', 'closedUnshipped', 'inFlight', 'remaining', 'total'] as const;
  if (keys.some((k) => typeof p[k] !== 'number')) return null;
  return {
    shipped: p.shipped as number,
    closedUnshipped: p.closedUnshipped as number,
    inFlight: p.inFlight as number,
    remaining: p.remaining as number,
    total: p.total as number,
  };
}

/** Every call the session made, as its transcript settled it: what it sent, returned, and whether it failed. */
function transcriptCalls(messages: unknown): AgentCall[] {
  if (!Array.isArray(messages)) return [];
  const calls: AgentCall[] = [];
  for (const entry of messages) {
    const toolCalls = (entry as { toolCalls?: unknown } | null)?.toolCalls;
    if (!Array.isArray(toolCalls)) continue;
    for (const tc of toolCalls) {
      const t = tc as {
        name?: unknown;
        input?: unknown;
        output?: unknown;
        isError?: unknown;
      } | null;
      if (!t || typeof t.name !== 'string') continue;
      const output =
        t.output === undefined || t.output === null
          ? null
          : typeof t.output === 'string'
            ? t.output
            : JSON.stringify(t.output);
      calls.push({ name: t.name, input: t.input ?? {}, output, isError: t.isError === true });
    }
  }
  return calls;
}

/**
 * What the screen judges an Agent session's turn by: its calls, with each `forge-runner api` read
 * also named as the Assistant read it is (`messaging/agent-reads.ts`), the reads an Agent session is
 * offered, and what every call returned. Status claims, tracker facts and figures are then held to
 * this turn's reads as they are in Assistant mode (REQ-30 BC-1, BC-2).
 */
function agentTurnReads(messages: unknown) {
  const calls = transcriptCalls(messages);
  const reads = agentReadsOf(calls);
  return {
    toolCalls: [
      ...calls.map((c) => ({
        name: c.name,
        arguments: JSON.stringify(c.input),
        ...(c.isError ? { isError: true } : {}),
      })),
      ...reads.map((r) => ({
        name: r.name,
        arguments: r.arguments,
        ...(r.isError ? { isError: true } : {}),
      })),
    ],
    offeredTools: AGENT_READS,
    toolResults: toolResultTexts(messages),
    namedResults: [
      ...namedToolResults(messages),
      ...reads.map((r) => ({ name: r.name, text: r.text, isError: r.isError })),
    ],
  };
}

/**
 * What each of the session's tool calls returned, as text: an Agent session's report runs are named
 * there. A result is settled onto its call (`toolCalls[].output`), or stands as its own `tool_result`
 * entry where no assistant entry held the call.
 */
function toolResultTexts(messages: unknown): string[] {
  if (!Array.isArray(messages)) return [];
  const asText = (v: unknown): string | null =>
    v === undefined || v === null ? null : typeof v === 'string' ? v : JSON.stringify(v);
  const out: string[] = [];
  for (const entry of messages) {
    const e = entry as { type?: unknown; toolOutput?: unknown; toolCalls?: unknown } | null;
    if (!e) continue;
    const own = e.type === 'tool_result' ? asText(e.toolOutput) : null;
    if (own !== null) out.push(own);
    if (!Array.isArray(e.toolCalls)) continue;
    for (const tc of e.toolCalls) {
      const output = asText((tc as { output?: unknown } | null)?.output);
      if (output !== null) out.push(output);
    }
  }
  return out;
}

/**
 * What each of the session's named tool calls returned, by the tool's name, refused ones marked:
 * a declared read's result grounds a figure (`messaging/figures-rule.ts:FIGURE_GROUNDING_RESULTS`).
 */
function namedToolResults(messages: unknown): ToolResultEntry[] {
  if (!Array.isArray(messages)) return [];
  const out: ToolResultEntry[] = [];
  for (const entry of messages) {
    const toolCalls = (entry as { toolCalls?: unknown } | null)?.toolCalls;
    if (!Array.isArray(toolCalls)) continue;
    for (const tc of toolCalls) {
      const t = tc as { name?: unknown; output?: unknown; isError?: unknown } | null;
      if (!t || typeof t.name !== 'string' || t.output === undefined || t.output === null) continue;
      const text = typeof t.output === 'string' ? t.output : JSON.stringify(t.output);
      out.push({ name: t.name, text, isError: t.isError === true });
    }
  }
  return out;
}

function finalAssistantText(messages: unknown): string | null {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messageRoleToTurnRole(messages[i]) !== 'assistant') continue;
    const content = (messages[i] as { content?: unknown }).content;
    if (typeof content === 'string' && content.trim().length > 0) return content.trim();
  }
  return null;
}

/**
 * Stamp this session as the one that delivers, at most once.
 */
async function claimDelivery(session: SessionRow, failure: string | null): Promise<boolean> {
  const at = new Date().toISOString();
  return claimSessionMarker(session, CONVERSATION_AGENT_MARKER, {
    claimedAt: at,
    ...(failure ? { deliveredAt: at, failure } : { failure: null }),
  });
}

/** The answer is in the transcript: stamp the fact, which is what the screen reads. */
async function stampDelivered(sessionId: string): Promise<void> {
  await stampSessionMarker(sessionId, CONVERSATION_AGENT_MARKER, {
    deliveredAt: new Date().toISOString(),
  });
}

/** Re-stamp which failure the venue was shown, once the delivery is already claimed. */
async function stampFailure(sessionId: string, failure: string): Promise<void> {
  await setSessionMarkerField(sessionId, CONVERSATION_AGENT_MARKER, 'failure', failure);
}

/** Where a held reply can be read, by the venue it was asked in. */
const HELD_REPLY_IS = {
  'web-agent-completion':
    'Use "Show the held reply" on this turn to read it as the session wrote it.',
  'agent-chat-completion': 'The reply is kept on the Agent session in Forge.',
} as const;

/** The notice a venue is shown in place of a reply the screen held. Never the "no answer" sentence: there was one. */
function heldNotice(meta: ConversationAgentMeta, held: HeldReply): string {
  return `The agent wrote a reply, but the reply check held it back. ${heldBecause(held.refusals)} ${HELD_REPLY_IS[meta.door]}`;
}

async function declinedOutcome(meta: ConversationAgentMeta): Promise<Outcome> {
  const refusal = unplacedRefusal(meta.windowId, await windowPlacement(meta.windowId));
  if (!refusal) return { kind: 'silent' };
  return { kind: 'failed', message: codeAuthored(meta.replies.failed), failure: refusal };
}

async function composeOutcome(
  session: SessionRow,
  meta: ConversationAgentMeta,
  staged: readonly StagedBlock[],
): Promise<Outcome> {
  const messages = session.status === 'completed' ? await readTranscript(session.id) : [];
  const text = session.status === 'completed' ? finalAssistantText(messages) : null;
  if (!text) {
    const named = agentTurnFailure(session);
    if (named) {
      return {
        kind: 'failed',
        message: codeAuthored(agentTurnFailureText(named)),
        failure: named.reason,
      };
    }
    return {
      kind: 'failed',
      message: codeAuthored(meta.replies.failed),
      failure:
        session.status === 'completed'
          ? 'the session finished without writing a reply'
          : `the session ended ${session.status}`,
    };
  }
  if (declinedTurn(text)) return await declinedOutcome(meta);
  const turn = agentTurnReads(messages);
  const verdict = await withRepairs(meta.door, [text], {
    screen: () =>
      screenReplyAtDoor(meta.door, {
        projectId: session.projectId,
        conversationId: meta.conversationId,
        segments: [text],
        toolCalls: turn.toolCalls,
        offeredTools: turn.offeredTools,
        progress: readProgressFacts(session.metadata),
        question: meta.question,
        toolResults: turn.toolResults,
        namedResults: turn.namedResults,
        heldBlocks: staged.map((b) => b.block.visual),
      }),
    rewrite: () => {
      throw new Error(`${meta.door} declares no repair; nothing can ask that session again`);
    },
  });
  if (verdict.kind === 'passed') {
    const message = screened(text, meta.door, verdict.verdict);
    if (!message) {
      throw new Error(
        `conversation-agent-bridge: session ${session.id} passed the ${meta.door} screen over a text its proof does not cover`,
      );
    }
    return { kind: 'answered', message, blocks: staged };
  }
  const held: HeldReply = {
    at: new Date().toISOString(),
    text,
    refusals: refusalsOf(verdict.verdict).map((r) => ({
      rule: r.rule,
      why: r.why,
      quote: r.quote,
      shape: r.shape,
      ...(r.unchecked ? { unchecked: r.unchecked } : {}),
    })),
    blocks: [...staged],
  };
  logger.warn(
    {
      sessionId: session.id,
      conversationId: meta.conversationId,
      rules: held.refusals.map((r) => r.rule),
      heldBlocks: staged.length,
    },
    'conversation-agent-bridge: the screen held the session reply; the room is told why',
  );
  return { kind: 'held', message: codeAuthored(heldNotice(meta, held)), held };
}

/** The blocks waiting on this session's reply, read once its delivery is claimed and nothing more can join them. */
async function stagedOf(sessionId: string): Promise<StagedBlock[]> {
  const read = await agentTurnOfSession(sessionId);
  return read.found ? (read.turn?.staged ?? []) : [];
}

/** Name in the turn's record the blocks nobody will see, and why. */
async function stampDropped(
  session: SessionRow,
  meta: ConversationAgentMeta,
  staged: readonly StagedBlock[],
  why: string,
): Promise<void> {
  if (staged.length === 0) return;
  logger.warn(
    { sessionId: session.id, conversationId: meta.conversationId, blocks: staged.length, why },
    'conversation-agent-bridge: the blocks this turn drew are dropped',
  );
  await setSessionMarkerField(session.id, CONVERSATION_AGENT_MARKER, 'droppedBlocks', [
    ...meta.droppedBlocks,
    ...droppedAs(staged, why),
  ]);
}

/**
 * Deliver one runner-hosted conversation reply, at most once.
 */
/**
 * The causes another box cannot cure: a person stopped it, the skill never synced, or a file it
 * carries cannot be read. A missing checkout, a credential that would not mint or a hand-over that
 * threw are about one box, so they fail over (ISS-219).
 */
const NO_FAILOVER: ReadonlySet<FailureCause> = new Set<FailureCause>([
  'user_cancelled',
  'skill_not_synced',
  'attachment_unreadable',
]);

async function deliverConversationAgentReplyOnce(session: SessionRow): Promise<void> {
  const meta = readConversationAgentMeta(session.metadata);
  if (!meta) return;
  if (meta.deliveredAt) return;
  if (meta.receiver) {
    await endRoomReceiverTurn(session, { ...meta, receiver: meta.receiver });
    return;
  }

  const transport = conversationTransport(meta.venue.adapter);
  if (!transport) {
    logger.error(
      { sessionId: session.id, adapter: meta.venue.adapter },
      'conversation-agent-bridge: no transport is registered for this venue; the answer is not delivered',
    );
    return;
  }

  if (transport.canDeliver && !(await transport.canDeliver(meta.venue))) {
    await claimDelivery(session, 'the room this was asked in is no longer reachable');
    logger.error(
      { sessionId: session.id, conversationId: meta.conversationId, adapter: meta.venue.adapter },
      'conversation-agent-bridge: the venue is no longer reachable; the answer is not posted',
    );
    return;
  }

  if (!(await claimDelivery(session, null))) return;
  const staged = await stagedOf(session.id);

  if (
    session.status !== 'completed' &&
    !NO_FAILOVER.has(resolveFailureCause(session.failureReason))
  ) {
    const failover = await redispatchConversationAgentTurn(session);
    if (failover.ok) {
      await stampDropped(
        session,
        meta,
        staged,
        'the turn moved to another box, whose session draws its own blocks',
      );
      await stampDelivered(session.id);
      return;
    }
  }

  const outcome = await composeOutcome(session, meta, staged);
  if (outcome.kind === 'silent') {
    await settleSilently(session, meta, staged, transport);
    return;
  }
  if (outcome.kind !== 'answered' && meta.venue.adapter !== 'web') {
    await settleUnanswered(session, meta, staged, transport, outcome);
    return;
  }
  const { message } = outcome;
  if (outcome.kind === 'held') {
    await setSessionMarkerField(session.id, CONVERSATION_AGENT_MARKER, 'held', outcome.held);
  }
  if (outcome.kind === 'failed') {
    await stampDropped(session, meta, staged, `no reply went out: ${outcome.failure}`);
  }

  try {
    const receipt = await transport.deliver(
      meta.venue,
      message,
      outcome.kind === 'answered' ? { blocks: outcome.blocks } : undefined,
    );
    await recordDeliveredReply({
      conversationId: meta.conversationId,
      projectId: meta.venue.projectId,
      text: message.text,
      receipt,
      deliveryKey: meta.deliveryKey,
      decision: 'handed-off',
      isTheDelivery: meta.venue.adapter === 'web',
    });
    await stampDelivered(session.id);
  } catch (err) {
    logger.error(
      { err, sessionId: session.id, conversationId: meta.conversationId },
      'conversation-agent-bridge: the reply could not be delivered; nothing was recorded',
    );
    await stampFailure(session.id, 'the reply could not be delivered to this room');
    return;
  }

  if (outcome.kind === 'failed') await stampFailure(session.id, outcome.failure);

  await transport
    .notifySettled?.(meta.venue)
    .catch((err: unknown) =>
      logger.warn(
        { err, sessionId: session.id, conversationId: meta.conversationId },
        'conversation-agent-bridge: delivered, but the settled event was not published',
      ),
    );
}

async function settleSilently(
  session: SessionRow,
  meta: ConversationAgentMeta,
  staged: readonly StagedBlock[],
  transport: NonNullable<ReturnType<typeof conversationTransport>>,
): Promise<void> {
  await stampDropped(session, meta, staged, 'the turn declined to reply, so nothing went out');
  await recordSilence({
    conversationId: meta.conversationId,
    projectId: meta.venue.projectId,
    reason: 'nothing-to-say',
  });
  await stampDelivered(session.id);
  await transport
    .notifySettled?.(meta.venue)
    .catch((err: unknown) =>
      logger.warn(
        { err, sessionId: session.id, conversationId: meta.conversationId },
        'conversation-agent-bridge: declined, but the settled event was not published',
      ),
    );
}

/**
 * A chat room's person reads no sentence of core's (ISS-2111 c16): a turn that failed or whose reply was
 * held posts nothing there, and its window is owed one more turn. The held reply stays on the marker.
 */
async function settleUnanswered(
  session: SessionRow,
  meta: ConversationAgentMeta,
  staged: readonly StagedBlock[],
  transport: NonNullable<ReturnType<typeof conversationTransport>>,
  outcome: Extract<Outcome, { kind: 'failed' | 'held' }>,
): Promise<void> {
  const failure =
    outcome.kind === 'failed'
      ? outcome.failure
      : `the reply check held the reply: ${heldBecause(outcome.held.refusals)}`;
  if (outcome.kind === 'held') {
    await setSessionMarkerField(session.id, CONVERSATION_AGENT_MARKER, 'held', outcome.held);
  } else {
    await stampDropped(session, meta, staged, `no reply went out: ${failure}`);
  }
  const owed = await oweHandedWindow(meta.windowId, failure);
  await stampDelivered(session.id);
  if (outcome.kind === 'failed') await stampFailure(session.id, failure);
  logger.warn(
    { sessionId: session.id, conversationId: meta.conversationId, owed, failure },
    'conversation-agent-bridge: no reply went to the room; core posts nothing in its place',
  );
  await transport
    .notifySettled?.(meta.venue)
    .catch((err: unknown) =>
      logger.warn(
        { err, sessionId: session.id, conversationId: meta.conversationId },
        'conversation-agent-bridge: unanswered, but the settled event was not published',
      ),
    );
}

/** Hands the kernel this module's delivery for a session that answers a conversation. */
export function registerConversationAgentBridge(): void {
  provideTerminalSessionBridge('conversationAgent', deliverConversationAgentReplyOnce);
}
