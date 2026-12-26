// A turn that could not answer a person leaves their messages owed: one more window over them, never a line of core's (ISS-2111 c16, ISS-875).

import { and, count, eq, gte } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationWindows } from '../db/schema-conversations.js';
import { logger } from '../lib/logger.js';
import { type ConversationWindowRow, openOrExtendWindow } from './windows.js';

export const OWED_TRIES = 2;

type Owed = Pick<
  ConversationWindowRow,
  'id' | 'conversationId' | 'projectId' | 'adapter' | 'firstSeq' | 'lastSeq' | 'origin'
>;

/** Opens the window again over the same messages where fewer than {@link OWED_TRIES} turns failed them; true where it did. */
export async function oweWindowAgain(window: Owed): Promise<boolean> {
  if (window.origin !== 'inbound') return false;
  const [failed] = await db
    .select({ n: count() })
    .from(conversationWindows)
    .where(
      and(
        eq(conversationWindows.conversationId, window.conversationId),
        eq(conversationWindows.decision, 'unreachable'),
        gte(conversationWindows.lastSeq, window.lastSeq),
      ),
    );
  if ((failed?.n ?? 0) >= OWED_TRIES) {
    logger.error(
      { windowId: window.id, conversationId: window.conversationId, tries: OWED_TRIES },
      'conversations: no turn could answer these messages; they stay unanswered and core says nothing in their place',
    );
    return false;
  }
  await openOrExtendWindow({
    conversationId: window.conversationId,
    projectId: window.projectId,
    adapter: window.adapter,
    seq: window.firstSeq,
    lastSeq: window.lastSeq,
    origin: 'inbound',
  });
  return true;
}

/**
 * A runner turn handed its window off and then could not answer it: the window is recorded unreachable
 * with why, so {@link OWED_TRIES} counts it, and owed again. False where the window is gone or not owed.
 */
export async function oweHandedWindow(windowId: string, failure: string): Promise<boolean> {
  const [row] = await db
    .update(conversationWindows)
    .set({ decision: 'unreachable', decisionDetail: { failure } })
    .where(eq(conversationWindows.id, windowId))
    .returning();
  return row ? oweWindowAgain(row) : false;
}
