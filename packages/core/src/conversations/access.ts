// Who may look at a room, who may change it, and who may change who is in it.
//
// Three different questions with three different answers, lifted out of
// `conversation-routes.ts` when the membership surface arrived so that both
// routers ask the same ones rather than each keeping a copy (ISS-1011).

import { eq } from 'drizzle-orm';
import { db as defaultDb, type TxOnly } from '../db/client.js';
import { conversations } from '../db/schema-conversations.js';
import { forbidden, notFound } from '../middleware/route-errors.js';
import type { Executor } from './db-executor.js';
import { listParticipants } from './participants.js';
import { assertConversationReadable, assertConversationWritable } from './scope.js';
import { type ConversationRow, getConversation } from './store.js';

/**
 * A one-to-one room is read by the people IN it, whatever roles its scope would grant. A room agent
 * writes as its organization's account (ISS-1993) with the person it answers kept as the token's
 * `onBehalfOf`, so that person is the one asked after (ISS-2116).
 */
export async function assertInTheRoom(
  row: ConversationRow,
  userId: string | null | undefined,
  tx: Executor = defaultDb,
  onBehalfOf?: string | null,
): Promise<void> {
  if (row.shape !== 'direct') return;
  const people = await listParticipants(row.id, tx);
  const inTheRoom = (id: string | null | undefined) =>
    id != null && people.some((p) => p.kind === 'person' && p.userId === id);
  if (inTheRoom(userId) || inTheRoom(onBehalfOf)) return;
  throw forbidden(
    `conversation ${row.id} is a one-to-one room and you are not one of its people, so there is nothing here for you to read`,
  );
}

/**
 * Who may change WHO IS IN a room: somebody already in it, whatever its shape.
 */
async function assertMembershipActor(
  row: ConversationRow,
  userId: string,
  tx: Executor = defaultDb,
): Promise<void> {
  const people = await listParticipants(row.id, tx);
  if (people.some((p) => p.kind === 'person' && p.userId === userId)) return;
  throw forbidden(
    people.some((p) => p.kind === 'person')
      ? `conversation ${row.id} is changed by the people in it and you are not one of them`
      : `conversation ${row.id} records none of its people — it is a ${row.adapter} room, and who is in it is decided where it lives rather than here`,
  );
}

/** The room, if this caller may look at it. */
export async function readableConversation(
  id: string,
  userId: string | null | undefined,
  onBehalfOf?: string | null,
): Promise<ConversationRow> {
  const row = await getConversation(id);
  if (!row) throw notFound('conversation not found');
  await assertConversationReadable(row.id, userId);
  await assertInTheRoom(row, userId, defaultDb, onBehalfOf);
  return row;
}

/** Renaming and deleting are writes, and a write takes more than a look. */
export async function writableConversation(
  id: string,
  userId: string,
  onBehalfOf?: string | null,
): Promise<ConversationRow> {
  const row = await getConversation(id);
  if (!row) throw notFound('conversation not found');
  await assertConversationWritable(row.id, userId);
  await assertInTheRoom(row, userId, defaultDb, onBehalfOf);
  return row;
}

/**
 * Run one membership change with the room held still underneath it.
 */
export async function withMembershipLock<T>(
  id: string,
  userId: string,
  run: (tx: TxOnly, room: ConversationRow, scope: string[]) => Promise<T>,
  db: typeof defaultDb = defaultDb,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, id))
      .for('update')
      .limit(1);
    const row = await getConversation(id, tx);
    if (!row) throw notFound('conversation not found');
    const scope = await assertConversationWritable(row.id, userId, tx);
    await assertMembershipActor(row, userId, tx);
    return run(tx, row, scope);
  });
}

/**
 * Whether this caller may change who is in this room — the same two questions, answered.
 */
export async function mayChangeMembership(row: ConversationRow, userId: string): Promise<boolean> {
  try {
    await assertConversationWritable(row.id, userId);
    await assertMembershipActor(row, userId);
    return true;
  } catch {
    return false;
  }
}
