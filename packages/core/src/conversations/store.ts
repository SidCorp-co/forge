// The conversation itself: opening a venue, appending a turn, reading the log.
//
// Everything here is transport-neutral. What a venue IS — a Rocket.Chat room,
// a thread inside one, a browser tab — the adapter decides; this module only
// knows the pair `(adapter, externalId)` that names it and the handle that
// gives it its scope.

import { and, asc, desc, eq, gte, inArray, like, lte, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db as defaultDb, type TxOnly } from '../db/client.js';
import type { ConversationWindowDecision } from '../db/schema-conversations.js';
import {
  type ConversationAdapter,
  type ConversationMessageRole,
  conversationMessages,
  conversations,
} from '../db/schema-conversations.js';
import type { ContentBlock } from '../lib/agent-stream-parser.js';
import { asBlocks } from './canonical-entry.js';
import type { Executor } from './db-executor.js';
import { resolveProjectHandle } from './handles.js';
import { attachOpeningHandle } from './participants.js';
import type { ConversationVenue } from './ports.js';
import { refuseConversation } from './refusals.js';
import { derivedScope } from './scope.js';

export { asBlocks, toCanonicalEntry } from './canonical-entry.js';

export {
  type ConversationListFilter,
  deleteConversation,
  effectiveConversationMode,
  getConversation,
  listConversationsInProject,
  renameConversation,
  setConversationArchived,
  setConversationPresence,
  setRoomQuiet,
  settleConversationMode,
} from './rooms.js';

import { type ConversationRow, findConversation, selection } from './rooms.js';

export { type ConversationRow, findConversation };

export interface ConversationImage {
  name: string;
  mime: string;
  /** Absolute URL the bytes can be re-fetched from; never the bytes themselves. */
  ref: string;
}

export interface StoredConversationMessage {
  id: string;
  seq: number;
  /** The transport's own id for this message, where it had one. */
  externalId: string | null;
  role: ConversationMessageRole;
  authorUserId: string | null;
  authorLabel: string | null;
  /** The transport's own id for whoever spoke, where it named one. */
  authorKey: string | null;
  /** The transport's own id for the message this one replies to or quotes, where it named one (ISS-1087). */
  replyToExternalId: string | null;
  content: string;
  /** Ordered canonical blocks, or null on a row written through the text-only door. */
  blocks: ContentBlock[] | null;
  images: ConversationImage[];
  deliveryProof: unknown;
  silenceReason: string | null;
  createdAt: Date;
}

async function assertVenueMatches(
  tx: Executor,
  row: ConversationRow,
  venue: ConversationVenue,
): Promise<void> {
  if (row.shape !== venue.shape) {
    throw refuseConversation(
      'CONVERSATION_SHAPE_CONFLICT',
      `conversation ${row.id} was opened as a ${row.shape} room and this message arrives as ${venue.shape}; a venue's shape is settled when it is first seen`,
    );
  }
  const scope = await derivedScope(row.id, tx);
  if (!scope.includes(venue.projectId)) {
    throw refuseConversation(
      'CONVERSATION_PROJECT_CONFLICT',
      `conversation ${row.id} (${row.adapter} ${row.externalId}) is about ${scope.join(', ') || 'no project'} and this message arrives bound to project ${venue.projectId}; rebind the room deliberately rather than widening it here`,
    );
  }
}

/**
 * The conversation this venue names, opened with its handle if it is new.
 */
export async function openConversation(
  venue: ConversationVenue,
  opts: { db?: typeof defaultDb } = {},
): Promise<ConversationRow> {
  const dbi = opts.db ?? defaultDb;

  const seen = await findConversation(venue.adapter, venue.externalId, dbi);
  if (seen) {
    await assertVenueMatches(dbi, seen, venue);
    return seen;
  }

  return dbi.transaction((tx) => openConversationIn(tx, venue));
}

/**
 * The same open, for a caller that already holds the transaction.
 */
export async function openConversationIn(
  tx: Executor,
  venue: ConversationVenue,
): Promise<ConversationRow> {
  {
    const handle = await resolveProjectHandle(tx, venue.projectId);
    const [inserted] = await tx
      .insert(conversations)
      .values({
        adapter: venue.adapter,
        externalId: venue.externalId,
        shape: venue.shape,
        title: venue.title ?? null,
        ecosystemId: venue.ecosystemId ?? null,
        requirementId: venue.requirementId ?? null,
      })
      .onConflictDoNothing({ target: [conversations.adapter, conversations.externalId] })
      .returning(selection);

    if (!inserted) {
      const raced = await findConversation(venue.adapter, venue.externalId, tx);
      if (!raced) {
        throw new Error(
          `conversations: ${venue.adapter} ${venue.externalId} neither inserted nor found`,
        );
      }
      await assertVenueMatches(tx, raced, venue);
      return raced;
    }

    await attachOpeningHandle(tx, inserted.id, handle.userId, venue.projectId);
    return inserted;
  }
}

interface AppendMessageArgs {
  conversationId: string;
  /**
   * The row's id, where the caller must know it BEFORE the insert; the column
   * default mints one otherwise.
   */
  id?: string | undefined;
  role: ConversationMessageRole;
  content: string;
  authorUserId?: string | null;
  authorLabel?: string | null;
  authorKey?: string | null;
  authorTokenId?: string | null;
  externalId?: string | null;
  replyToExternalId?: string | null;
  images?: readonly ConversationImage[] | undefined;
  /** Ordered canonical blocks for this row; omit on a caller that has only text. */
  blocks?: readonly ContentBlock[] | null | undefined;
  deliveryProof?: unknown;
  silenceReason?: string | null;
  /**
   * The person this agent reply waits on: its turn called `await_reply`, this is the text it wrote,
   * and this is whom the turn answered (ISS-277). Absent on every row that awaits nothing.
   */
  awaitsReplyFrom?: string | null | undefined;
  db?: typeof defaultDb;
}

/** Append one turn. Every row already in the conversation is left alone. */
export async function appendMessage(args: AppendMessageArgs): Promise<StoredConversationMessage> {
  const [only] = await appendMessages({
    conversationId: args.conversationId,
    messages: [args],
    ...(args.db ? { db: args.db } : {}),
  });
  if (!only) throw new Error('conversation_messages: insert returned no row');
  return only;
}

interface AppendMessagesArgs {
  conversationId: string;
  messages: ReadonlyArray<Omit<AppendMessageArgs, 'conversationId' | 'db'>>;
  db?: typeof defaultDb;
}

/**
 * Append a whole turn's messages, in order, as ONE write.
 */
export async function appendMessages(
  args: AppendMessagesArgs,
): Promise<StoredConversationMessage[]> {
  const dbi = args.db ?? defaultDb;
  if (args.messages.length === 0) return [];
  return dbi.transaction((tx) => appendMessagesIn(tx, args));
}

export async function appendMessagesIn(
  tx: TxOnly,
  args: Omit<AppendMessagesArgs, 'db'>,
): Promise<StoredConversationMessage[]> {
  if (args.messages.length === 0) return [];
  {
    const [live] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, args.conversationId))
      .for('update')
      .limit(1);
    if (!live) {
      throw new HTTPException(404, {
        message: `no conversation ${args.conversationId} to append to`,
        cause: { code: 'NOT_FOUND' },
      });
    }

    const [top] = await tx
      .select({ seq: conversationMessages.seq })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, args.conversationId))
      .orderBy(desc(conversationMessages.seq))
      .limit(1);

    const rows = await tx
      .insert(conversationMessages)
      .values(
        args.messages.map((m, i) => ({
          conversationId: args.conversationId,
          ...(m.id ? { id: m.id } : {}),
          seq: (top?.seq ?? -1) + 1 + i,
          role: m.role,
          authorUserId: m.authorUserId ?? null,
          authorLabel: m.authorLabel ?? null,
          authorKey: m.authorKey ?? null,
          authorTokenId: m.authorTokenId ?? null,
          content: m.content,
          externalId: m.externalId ?? null,
          replyToExternalId: m.replyToExternalId ?? null,
          images: (m.images && m.images.length > 0 ? [...m.images] : null) as never,
          blocks: (m.blocks && m.blocks.length > 0 ? [...m.blocks] : null) as never,
          deliveryProof: (m.deliveryProof ?? null) as never,
          silenceReason: m.silenceReason ?? null,
          awaitsReply: Boolean(m.awaitsReplyFrom),
          awaitsReplyFrom: m.awaitsReplyFrom ?? null,
        })),
      )
      .returning();
    if (rows.length !== args.messages.length) {
      throw new Error('conversation_messages: insert returned fewer rows than it was given');
    }

    await tx
      .update(conversations)
      .set({ updatedAt: new Date() })
      .where(eq(conversations.id, args.conversationId));

    return rows.map(toStored);
  }
}

/**
 * Takes the conversation's row FOR UPDATE, the lock an append asks for, before a write whose foreign key
 * to the row would first take a shared one: two such writers otherwise deadlock (FB-1922).
 */
export async function lockConversationIn(tx: TxOnly, conversationId: string): Promise<void> {
  await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .for('update');
}

export async function appendMessagesInOnce(
  tx: TxOnly,
  args: Omit<AppendMessagesArgs, 'db'>,
): Promise<StoredConversationMessage[]> {
  const ids = args.messages.flatMap((m) => (m.externalId ? [m.externalId] : []));
  const held =
    ids.length === 0
      ? []
      : await tx
          .select({ externalId: conversationMessages.externalId })
          .from(conversationMessages)
          .where(
            and(
              eq(conversationMessages.conversationId, args.conversationId),
              inArray(conversationMessages.externalId, ids),
            ),
          );
  const stored = new Set(held.map((r) => r.externalId));
  return appendMessagesIn(tx, {
    ...args,
    messages: args.messages.filter((m) => !m.externalId || !stored.has(m.externalId)),
  });
}

/**
 * The messages a closed seq range holds, oldest first.
 */
export async function readMessagesInRange(
  conversationId: string,
  range: {
    firstSeq: number;
    lastSeq: number;
    limit: number;
    /** Which end of the range `limit` keeps; the newest, absent. */
    order?: 'newest-first' | 'oldest-first';
  },
  tx: Executor = defaultDb,
): Promise<StoredConversationMessage[]> {
  const oldestFirst = range.order === 'oldest-first';
  const rows = await tx
    .select()
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        gte(conversationMessages.seq, range.firstSeq),
        lte(conversationMessages.seq, range.lastSeq),
      ),
    )
    .orderBy(oldestFirst ? asc(conversationMessages.seq) : desc(conversationMessages.seq))
    .limit(range.limit);
  return (oldestFirst ? rows : rows.reverse()).map(toStored);
}

/** The last `limit` turns, oldest first. */
export async function readMessages(
  conversationId: string,
  limit: number,
  tx: Executor = defaultDb,
): Promise<StoredConversationMessage[]> {
  const rows = await tx
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, conversationId))
    .orderBy(desc(conversationMessages.seq))
    .limit(limit);
  return rows.reverse().map(toStored);
}

/**
 * Which of these transport ids name a message one of THESE handles delivered on this adapter.
 */
export async function assistantSentExternalIds(
  adapter: ConversationAdapter,
  handleUserIds: readonly string[],
  ids: readonly string[],
  venueScope: string | null = null,
  tx: Executor = defaultDb,
): Promise<Set<string>> {
  if (ids.length === 0 || handleUserIds.length === 0) return new Set();
  const withinScope = venueScope
    ? [like(conversations.externalId, `${venueScope.replace(/[\\%_]/g, '\\$&')}%`)]
    : [];
  const rows = await tx
    .select({ externalId: conversationMessages.externalId })
    .from(conversationMessages)
    .innerJoin(conversations, eq(conversations.id, conversationMessages.conversationId))
    .where(
      and(
        eq(conversations.adapter, adapter),
        ...withinScope,
        eq(conversationMessages.role, 'assistant'),
        inArray(conversationMessages.authorUserId, [...handleUserIds]),
        inArray(conversationMessages.externalId, [...ids]),
      ),
    );
  return new Set(rows.flatMap((r) => (r.externalId ? [r.externalId] : [])));
}
/**
 * What was already delivered under this key, in the words of the decision that sent it.
 */
export async function deliveredDecisionUnderKey(
  conversationId: string,
  deliveryKey: string,
  tx: Executor = defaultDb,
): Promise<ConversationWindowDecision | null> {
  const [row] = await tx
    .select({ proof: conversationMessages.deliveryProof })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        sql`${conversationMessages.deliveryProof}->>'deliveryKey' = ${deliveryKey}`,
      ),
    )
    .limit(1);
  if (!row) return null;
  const proof = row.proof as { decision?: unknown } | null;
  return typeof proof?.decision === 'string'
    ? (proof.decision as ConversationWindowDecision)
    : 'answered';
}
/**
 * The conversations one project's handle speaks in, newest first.
 *
 * Bounded by `limit`/`offset` where the caller has a page; unbounded where it
 * must authorize each row before it knows what a page contains.
 */

function toStored(row: typeof conversationMessages.$inferSelect): StoredConversationMessage {
  return {
    id: row.id,
    seq: row.seq,
    role: row.role,
    authorUserId: row.authorUserId,
    authorLabel: row.authorLabel,
    authorKey: row.authorKey,
    content: row.content,
    externalId: row.externalId,
    replyToExternalId: row.replyToExternalId,
    blocks: asBlocks(row.blocks),
    images: asImages(row.images),
    deliveryProof: row.deliveryProof ?? null,
    silenceReason: row.silenceReason,
    createdAt: row.createdAt,
  };
}

function asImages(value: unknown): ConversationImage[] {
  if (!Array.isArray(value)) return [];
  const out: ConversationImage[] = [];
  for (const i of value) {
    if (!i || typeof i !== 'object') continue;
    const rec = i as Record<string, unknown>;
    if (typeof rec.name !== 'string' || typeof rec.mime !== 'string') continue;
    if (typeof rec.ref !== 'string' || rec.ref.length === 0) continue;
    out.push({ name: rec.name, mime: rec.mime, ref: rec.ref });
  }
  return out;
}

/**
 * The token a message was sent with, or null where its author used none. Read apart from
 * {@link StoredConversationMessage}, which every reader of the room is served: which token
 * another person holds is not theirs to see.
 */
export async function messageAuthorTokenId(
  messageId: string,
  tx: Executor = defaultDb,
): Promise<string | null> {
  const [row] = await tx
    .select({ authorTokenId: conversationMessages.authorTokenId })
    .from(conversationMessages)
    .where(eq(conversationMessages.id, messageId))
    .limit(1);
  return row?.authorTokenId ?? null;
}

/**
 * An inbound message's content replaced where a secret was kept in it unscrubbed (ISS-1353): the
 * transport's id names it in its conversation. How many rows it changed (0 or 1).
 */
export async function redactInboundContent(
  tx: TxOnly,
  args: { conversationId: string; externalId: string; content: string },
): Promise<number> {
  const changed = await tx
    .update(conversationMessages)
    .set({ content: args.content })
    .where(
      and(
        eq(conversationMessages.conversationId, args.conversationId),
        eq(conversationMessages.externalId, args.externalId),
        eq(conversationMessages.role, 'user'),
      ),
    )
    .returning({ id: conversationMessages.id });
  return changed.length;
}

/**
 * A sent message's content replaced where the chat server replaced its text in place (a master's
 * post taking the bot's answer, `support/one-voice.ts:replaceAnswer`, or a master editing or deleting
 * its own, `support/master-post-edit.ts`): the transport's id names it in its conversation.
 * How many rows it changed (0 or 1).
 */
export async function replaceSentContent(
  args: { conversationId: string; externalId: string; content: string },
  tx: Executor = defaultDb,
): Promise<number> {
  const changed = await tx
    .update(conversationMessages)
    .set({ content: args.content })
    .where(
      and(
        eq(conversationMessages.conversationId, args.conversationId),
        eq(conversationMessages.externalId, args.externalId),
        eq(conversationMessages.role, 'assistant'),
      ),
    )
    .returning({ id: conversationMessages.id });
  return changed.length;
}
