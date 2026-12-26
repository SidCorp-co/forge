/**
 * What the transcript keeps of a reply a venue was actually shown.
 *
 * One door, because there is one thing to record: the sentence that went out,
 * under the project's own handle, with the receipt its transport returned.
 */

import type { ConversationAdapter } from '../db/schema-conversations.js';
import type { ContentBlock } from '../lib/agent-stream-parser.js';
import { logger } from '../lib/logger.js';
import { handleForProject } from './participants.js';
import type { DeliveryReceipt, ScreenedMessage } from './ports.js';
import { appendMessage, findConversation } from './store.js';

interface DeliveredReply {
  conversationId: string;
  projectId: string;
  /** The exact text the venue was shown. */
  text: string;
  /**
   * The id the row takes, where the caller streamed this turn under one.
   */
  messageId?: string | undefined;
  /**
   * The ordered blocks of the turn this reply ended, where the caller accumulated them.
   */
  blocks?: readonly ContentBlock[] | null | undefined;
  receipt: DeliveryReceipt;
  /**
   * The door the text was screened at (`doorOf`), kept on the row so a read can tell which voice
   * replied (`support/room-kind-metrics.ts:KIND_OF_DOOR`).
   */
  door?: string | undefined;
  /**
   * The stable key this delivery answers, where the caller has one.
   */
  deliveryKey?: string | undefined;
  /**
   * Which decision this delivery WAS, where it was not an ordinary answer.
   */
  decision?: string | undefined;
  /**
   * The person the reply waits on: the turn that wrote `text` called `await_reply`, and this is
   * the person that turn answered. Only the model's own screened text carries it, never a
   * code-authored line (ISS-277).
   */
  awaitsReplyFrom?: string | null | undefined;
  /**
   * The person whose authority the turn that wrote this reply ran under. Its tool inputs and
   * outputs ran with their permissions, so only they are shown them (`toolContentFor`).
   */
  askedBy?: string | null | undefined;
  /**
   * The row IS the delivery: a web room shows only what its transcript holds, so a write that
   * fails lost the reply, and the caller is told rather than left to record it as delivered.
   */
  isTheDelivery?: boolean | undefined;
}

/** The door a delivered message was screened at, or `code-authored` for a line this codebase wrote. */
export const doorOf = (message: ScreenedMessage): string => message.proof?.door ?? 'code-authored';

/**
 * Append what the venue was shown, as the assistant's own row.
 */
export async function recordDeliveredReply(reply: DeliveredReply): Promise<void> {
  try {
    await appendMessage({
      conversationId: reply.conversationId,
      role: 'assistant',
      content: reply.text,
      ...(reply.messageId ? { id: reply.messageId } : {}),
      ...(reply.blocks && reply.blocks.length > 0 ? { blocks: reply.blocks } : {}),
      awaitsReplyFrom: reply.awaitsReplyFrom ?? null,
      authorUserId: await handleForProject(reply.conversationId, reply.projectId),
      externalId: reply.receipt.messageId,
      deliveryProof: {
        ...reply.receipt,
        ...(reply.door ? { door: reply.door } : {}),
        ...(reply.deliveryKey ? { deliveryKey: reply.deliveryKey } : {}),
        ...(reply.deliveryKey && reply.decision ? { decision: reply.decision } : {}),
        ...(reply.askedBy ? { askedBy: reply.askedBy } : {}),
      },
    });
  } catch (err) {
    if (reply.isTheDelivery) throw err;
    logger.warn(
      { err, conversationId: reply.conversationId },
      'conversations: delivered, but the transcript could not record it',
    );
  }
}

/**
 * A turn that chose to say nothing, recorded as the reason rather than as nothing.
 */
export async function recordSilence(args: {
  conversationId: string;
  projectId: string;
  reason: string;
}): Promise<void> {
  try {
    await appendMessage({
      conversationId: args.conversationId,
      role: 'assistant',
      content: '',
      authorUserId: await handleForProject(args.conversationId, args.projectId),
      silenceReason: args.reason,
    });
  } catch (err) {
    logger.warn(
      { err, conversationId: args.conversationId },
      'conversations: a turn declined and the silence could not be recorded',
    );
  }
}

/**
 * The same, for a caller holding a venue's external id rather than a conversation.
 */
export async function recordDeliveredReplyToVenue(args: {
  adapter: ConversationAdapter;
  externalId: string;
  projectId: string;
  text: string;
  receipt: DeliveryReceipt;
}): Promise<void> {
  try {
    const conversation = await findConversation(args.adapter, args.externalId);
    if (!conversation) return;
    await recordDeliveredReply({
      conversationId: conversation.id,
      projectId: args.projectId,
      text: args.text,
      receipt: args.receipt,
    });
  } catch (err) {
    logger.warn(
      { err, adapter: args.adapter, externalId: args.externalId },
      'conversations: delivered, but the transcript could not be reached',
    );
  }
}
