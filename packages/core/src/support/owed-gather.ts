// A message the room agent decided to gather on is owed an answer until its thread has one (ISS-1685).
// FB-994, 2026-12-03: the owner's four rulings got `gather`, the answers arrived, the turn taking them
// failed, and the retry was handed only the last answer and stayed silent; nothing held the message,
// and a daily review's relay 46 hours later read as its answer. Core does not answer for the agent:
// it hands the message back to the session, naming it, on every turn until its thread is answered.
// Owed is the owner's message, or one naming the bot, that a turn took and decided `gather` on, with
// the gathered answers handed (a core hand after the decision) or the bound past, and no answer of the
// thread since: a report's relay (`thread-answer.ts:reportHandedAt`) answers none.

import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { ownersOfThread } from './owner-of-thread.js';
import type { RoomRow } from './store.js';
import { answersThread, reportHandedAt } from './thread-answer.js';

/** How long after a gather decision its message is owed with no answers handed: the gathering has had its time. */
export const GATHER_OWED_AFTER_MS = 30 * 60_000;
/** A decision older than this is no one's wait any more. */
const STALE_AFTER_MS = 3 * 24 * 60 * 60_000;

/** A message decided gather and not yet answered. */
export interface OwedGather {
  thread: string;
  /** The chat message id, as the session decided on it. */
  message: string;
  decidedAt: Date;
}

/** The gather-decided messages of `room` that nothing has answered, oldest first. */
export async function gatherOwedOf(room: RoomRow, now: Date = new Date()): Promise<OwedGather[]> {
  const decisions = await db
    .select({
      thread: supportActions.thread,
      input: supportActions.input,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'routing_decided'),
        sql`${supportActions.input}->>'message' IS NOT NULL`,
        gt(supportActions.createdAt, new Date(now.getTime() - STALE_AFTER_MS)),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  // a message's last decision stands: a later answer, ask or silence settles a gather
  const last = new Map<string, { thread: string; message: string; decision: string; at: Date }>();
  for (const d of decisions) {
    const i = d.input as { message: string; decision: string };
    last.set(`${d.thread}\u0000${i.message}`, {
      thread: d.thread,
      message: i.message,
      decision: i.decision,
      at: d.at,
    });
  }
  const gathered = [...last.values()].filter((d) => d.decision === 'gather');
  if (gathered.length === 0) return [];
  const owed: OwedGather[] = [];
  for (const g of gathered) {
    // an operations room names no owner: a technical thread reads its projects' (ownersOfThread)
    const owners = await ownersOfThread(room, g.thread);
    const [message] = await db
      .select()
      .from(supportActions)
      .where(
        and(
          eq(supportActions.roomId, room.id),
          eq(supportActions.thread, g.thread),
          eq(supportActions.kind, 'message_in'),
          eq(supportActions.actorKind, 'member'),
          eq(supportActions.externalId, g.message),
        ),
      )
      .limit(1);
    if (!message) continue;
    const addressed = (message.input as { addressed?: string } | null)?.addressed;
    if (!(message.actorKey !== null && owners.includes(message.actorKey)) && addressed !== 'you')
      continue;
    const answersHanded = await db
      .select({ id: supportActions.id })
      .from(supportActions)
      .where(
        and(
          eq(supportActions.roomId, room.id),
          eq(supportActions.thread, g.thread),
          eq(supportActions.kind, 'message_in'),
          eq(supportActions.actorKind, 'core'),
          gt(supportActions.createdAt, g.at),
          sql`${supportActions.deliveredAt} IS NOT NULL`,
        ),
      )
      .limit(1);
    if (answersHanded.length === 0 && now.getTime() - g.at.getTime() < GATHER_OWED_AFTER_MS) {
      continue;
    }
    const answers = await db
      .select({
        kind: supportActions.kind,
        actorKind: supportActions.actorKind,
        at: supportActions.createdAt,
      })
      .from(supportActions)
      .where(
        and(
          eq(supportActions.roomId, room.id),
          eq(supportActions.thread, g.thread),
          gt(supportActions.createdAt, g.at),
          answersThread,
        ),
      )
      .orderBy(desc(supportActions.createdAt));
    let answered = false;
    for (const a of answers) {
      const relay =
        a.kind === 'reply' && a.actorKind === 'session'
          ? await reportHandedAt(room.id, g.thread, a.at)
          : null;
      if (relay && message.deliveredAt && message.deliveredAt < relay) continue;
      answered = true;
      break;
    }
    if (!answered) owed.push({ thread: g.thread, message: g.message, decidedAt: g.at });
  }
  return owed;
}

/**
 * The note a turn carries for a message it decided to gather on and has not answered: the fact, the
 * message named, and the two ways to settle it; the words to the person stay the agent's.
 */
export function gatherOwedNote(owed: OwedGather): string {
  return `You decided to gather on message ${owed.message} of this thread (${owed.decidedAt.toISOString()}), and nothing has answered it: a post made of facts handed to you since is no answer to it. It is owed its answer now. Answer it in your own words from what you hold, the whole of what it asked, in one post; where you hold nothing yet, ask the person what you still need (decision ask). Where it needs no post, stay silent with support.silent naming message ${owed.message} and why. It stays handed to you on each turn until its thread is answered.`;
}
