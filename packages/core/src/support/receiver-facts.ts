// Facts a receiver turn carries beside the messages to place (ISS-2111): whose words a message is, which placed message
// it answers, and the unplaced backlog nothing else reads. Core reads who wrote and what was replied to, never meaning.

import { and, asc, eq, inArray } from 'drizzle-orm';
import { resolveSpeaker } from '../assistant/index.js';
import { channelOf, readUnplaced, type StoredConversationMessage } from '../conversations/index.js';
import { db } from '../db/client.js';
import { conversationPlacements } from '../db/schema-conversation-tree.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { markedOutOfBacklog } from './receiver-backlog.js';
import { incidentOwnersOf } from './room-incident-store.js';
import type { RoomRow } from './store.js';
import { roomAuth } from './thread.js';

export async function ownerMessageIds(
  room: RoomRow,
  messages: readonly StoredConversationMessage[],
): Promise<Set<string>> {
  const out = new Set<string>();
  const written = messages.filter((m) => m.role === 'user');
  if (written.length === 0) return out;
  const owners = new Set(await incidentOwnersOf(room.projectId));
  let namespace: string | null = null;
  for (const m of written) {
    if (m.authorUserId) {
      if (owners.has(m.authorUserId)) out.add(m.id);
      continue;
    }
    if (!m.authorKey) continue;
    try {
      namespace ??= (await roomAuth(room)).namespace;
      const who = await resolveSpeaker(
        { source: 'rocketchat', namespace, externalId: m.authorKey },
        room.projectId,
      );
      if (who.linked && owners.has(who.userId)) out.add(m.id);
    } catch {}
  }
  return out;
}

export interface Reply {
  message: string;
  node: string;
}

export async function placedRepliesOf(
  conversation: string,
  messages: readonly StoredConversationMessage[],
): Promise<Map<string, Reply>> {
  const wanted = [
    ...new Set(messages.flatMap((m) => (m.replyToExternalId ? [m.replyToExternalId] : []))),
  ];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({
      external: conversationMessages.externalId,
      node: conversationPlacements.nodeId,
    })
    .from(conversationMessages)
    .innerJoin(
      conversationPlacements,
      eq(conversationPlacements.messageId, conversationMessages.id),
    )
    .where(
      and(
        eq(conversationMessages.conversationId, conversation),
        inArray(conversationMessages.externalId, wanted),
      ),
    )
    .orderBy(asc(conversationPlacements.revision), asc(conversationPlacements.ord));
  const nodeOf = new Map(rows.flatMap((r) => (r.external ? [[r.external, r.node] as const] : [])));
  return new Map(
    messages.flatMap((m) => {
      const node = m.replyToExternalId ? nodeOf.get(m.replyToExternalId) : undefined;
      return m.replyToExternalId && node ? [[m.id, { message: m.replyToExternalId, node }]] : [];
    }),
  );
}

export const BACKLOG_SHOWN = 10;

export interface Backlog {
  shown: { id: string; seq: number; at: string }[];
  read: number;
  limit: number;
  capped: boolean;
}

export async function unplacedBacklog(
  conversation: string,
  placing: ReadonlySet<string>,
): Promise<Backlog> {
  const channel = await channelOf(db, conversation);
  if (!channel) return { shown: [], read: 0, limit: 0, capped: false };
  const [view, marked] = await Promise.all([
    readUnplaced(channel),
    markedOutOfBacklog(conversation),
  ]);
  const rest = view.messages.filter((m) => !placing.has(m.id) && !marked.has(m.id));
  return {
    shown: rest.slice(0, BACKLOG_SHOWN),
    read: view.messages.length,
    limit: view.limit,
    capped: view.capped,
  };
}

export const RULING_LINE = (ids: readonly string[]) =>
  `A ruling to record: ${ids.length} message(s) under "Place now" (${ids.join(', ')}) carry \`owner: true\`, written by the room's owner. Where one is a clear ruling (how the work is to be done, a number, a choice, "from now on"), record it as a decision beside placing it, decided by that person with the message as evidence (section 6); a ruling placed only as a point never reaches the thread's decisions.`;

export const REPLY_LINE =
  'A message with `repliesTo` answers a message already placed on that point: it is a follow-up of the same subject, so `attach` it under that point (or `update` it); never open a second root for it. Follow-ups on one subject are one root and its details.';

export const WAITS_LINE =
  'A wait whose work or answer is already in the turns, the points or the decisions below is settled: `close` it in this turn ({ act: "close", node, state: "closed" }). Only live waits are listed; do not reopen a closed one.';

function backlogText(thread: string, b: Backlog): string {
  const cap = b.capped
    ? `The read is capped at ${b.limit}: older or newer unplaced messages lie beyond it and reach a later turn as these are placed.`
    : `${b.read} unplaced in all.`;
  return `Earlier messages of this thread nobody has placed (the oldest ${b.shown.length}; ${cap}) — read each with support.tree {"thread":"${thread}","door":"branch","payload":{"message":"<id>"}} and place it, an "ok" included, in this turn:\n${b.shown.map((m) => JSON.stringify({ unplaced: m.id, at: m.at })).join('\n')}`;
}

export async function placeFactsOf(
  room: RoomRow,
  t: { conversation: string; thread: string },
  toPlace: readonly StoredConversationMessage[],
  placing: ReadonlySet<string>,
): Promise<{ headOf: (m: StoredConversationMessage) => object; lines: string[] }> {
  const [owners, replies, backlog] = await Promise.all([
    ownerMessageIds(room, toPlace),
    placedRepliesOf(t.conversation, toPlace),
    unplacedBacklog(t.conversation, placing),
  ]);
  return {
    headOf: (m) => ({
      ...(owners.has(m.id) ? { owner: true } : {}),
      ...(replies.has(m.id) ? { repliesTo: replies.get(m.id) } : {}),
    }),
    lines: [
      ...(backlog.shown.length > 0 ? [backlogText(t.thread, backlog)] : []),
      ...(owners.size > 0 ? [RULING_LINE([...owners])] : []),
      ...(replies.size > 0 ? [REPLY_LINE] : []),
    ],
  };
}
