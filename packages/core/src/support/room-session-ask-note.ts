// The turn a keeper hands a live session about a message that stands unanswered (ISS-1726): the note
// names the message, who wrote it, when, and a bounded excerpt, so the session decides on what it can
// read here.

import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { deliverWaiting } from './dispatch.js';
import { knownThread } from './outcome.js';
import type { Fault } from './room-session-watch.js';
import { insertAction, type RoomRow } from './store.js';

/** The turn handed to a live session naming a message that stands unanswered: its answer or its mark. */
export const ASK_TOOL = 'room_session_ask';

/** How much of a stale message's text the ask carries. */
export const ASK_EXCERPT_CHARS = 280;

/** A recorded member message: who wrote it, when, and what it said. */
export interface WrittenMessage {
  writer: string | null;
  at: Date;
  text: string;
}

/** The member message the room recorded under the chat server's `message` id, or null. */
export async function writtenMessage(
  roomId: string,
  message: string,
): Promise<WrittenMessage | null> {
  const [row] = await db
    .select({
      writer: supportActions.actorLabel,
      key: supportActions.actorKey,
      at: supportActions.createdAt,
      text: sql<string>`coalesce(${supportActions.input}->>'text', '')`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.externalId, message),
        eq(supportActions.kind, 'message_in'),
      ),
    )
    .limit(1);
  return row ? { writer: row.writer ?? row.key ?? null, at: row.at, text: row.text } : null;
}

/**
 * The note of a keeper's ask (ISS-1726): it names the stale message, who wrote it, when, and a bounded
 * excerpt of its text, in every room kind, so the session decides on what it can read here even where
 * the thread's own read cannot serve it. The excerpt is the member's words, marked as untrusted.
 */
export function askNote(args: {
  thread: string;
  message: string | null;
  minutes: number;
  written: WrittenMessage | null;
}): string {
  const which = args.message ? ` (message ${args.message})` : '';
  const text = args.written?.text.replace(/\s+/g, ' ').trim() ?? '';
  const excerpt = args.written
    ? ` It was written by ${args.written.writer ?? 'a member'} at ${args.written.at.toISOString()}${text ? `: ${markUntrusted(text.length > ASK_EXCERPT_CHARS ? `${text.slice(0, ASK_EXCERPT_CHARS)}…` : text, { source: 'the stale message' })}` : ' and carries no text'}.`
    : '';
  return `A message in this thread${which} has stood unanswered for over ${args.minutes} minutes.${excerpt} Read it (support.thread serves the thread, replies included) and decide: answer it, or, where it needs no reply from you (it is for someone else, or you have seen it and nothing is owed), mark it with support.silent { thread: "${args.thread}"${args.message ? `, message: "${args.message}"` : ''}, reason } and a short reason. Either is fine; nothing is posted by this note.`;
}

/**
 * Hand the live session a turn naming the message that stands: answer it, or mark it as needing no
 * reply with a short reason. Posts nothing; the session decides, and the record keeps its decision.
 */
export async function askSession(
  room: RoomRow,
  fault: Extract<Fault, { kind: 'ask' }>,
  minutes: number,
  sessionId: string,
): Promise<void> {
  // the oldest, and each other message standing that this session was never asked about: a message a
  // completed turn left unanswered (`turn_unanswered`) is handed no other way (ISS-1792)
  const standing = [
    { at: new Date(fault.standing), thread: fault.thread, message: fault.message },
    ...fault.alsoStanding,
  ];
  let asked = false;
  for (const m of standing) {
    const conversationId = await knownThread(room, m.thread);
    const written = m.message ? await writtenMessage(room.id, m.message) : null;
    const row = await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId,
      thread: m.thread,
      kind: 'message_in',
      actorKind: 'core',
      tool: ASK_TOOL,
      input: { note: askNote({ thread: m.thread, message: m.message, minutes, written }) },
      output: { standing: m.at.toISOString(), sessionId },
    });
    asked ||= Boolean(row);
  }
  if (asked) await deliverWaiting(room.id);
}
