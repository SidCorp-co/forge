// The asks a master put to a person whose waiting message is no longer owed (ISS-1985 criteria 4, 6).

import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import {
  ASKED_NO_ANSWER_AFTER_MS,
  ASKED_TOOL,
  type AskedOf,
  repliedSince,
} from './master-voice-asked.js';
import { askedPersonOf } from './master-voice-asked-person.js';

/** How long an ask whose waiting message is closed stays listed while nobody answers it. */
const OPEN_ASK_LISTED_FOR_MS = 7 * 24 * 3_600_000;

/** An ask still waiting on a person whose waiting message is no longer owed: a note closed beside it, a post that answered the thread. */
export interface OpenAskOutsideOwed {
  /** The waiting message the ask answers. */
  id: string;
  rid: string;
  thread: string;
  /** The ask's words, as recorded. */
  text: string;
  /** Who it was put to, else null. */
  to: string | null;
  asked: AskedOf;
}

/**
 * The asks of this project that the owed list does not carry because their waiting message is closed (a note
 * core wrote that a later check result closed, say) yet nobody has answered the person: still open, so the
 * brief lists them as waiting and a summary never says nothing waits on that person (ISS-1985 criteria 4, 6).
 */
export async function openAsksOutsideOwed(
  projectId: string,
  owedIds: readonly string[],
  now: Date = new Date(),
): Promise<OpenAskOutsideOwed[]> {
  const waiting = alias(supportActions, 'waiting_message');
  const marks = await db
    .select({
      of: sql<string>`${supportActions.input}->>'of'`,
      text: sql<string | null>`${supportActions.input}->>'text'`,
      to: sql<string | null>`${supportActions.input}->>'to'`,
      postedThread: sql<string | null>`${supportActions.input}->>'postedThread'`,
      postedRid: sql<string | null>`${supportActions.input}->>'postedRid'`,
      at: supportActions.createdAt,
      messageId: sql<string | null>`${supportActions.output}->>'messageId'`,
      rid: supportRooms.rid,
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      ofKind: waiting.actorKind,
      ofLabel: waiting.actorLabel,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .leftJoin(waiting, sql`${waiting.id}::text = ${supportActions.input}->>'of'`)
    .where(
      and(
        eq(supportActions.tool, ASKED_TOOL),
        eq(supportActions.projectId, projectId),
        gt(supportActions.createdAt, new Date(now.getTime() - OPEN_ASK_LISTED_FOR_MS)),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(50);
  const out: OpenAskOutsideOwed[] = [];
  const seen = new Set<string>(owedIds);
  for (const m of marks) {
    if (seen.has(m.of)) continue;
    seen.add(m.of);
    if (await repliedSince(m.rid, m.thread, m.at)) continue;
    if (m.postedThread && (await repliedSince(m.postedRid ?? m.rid, m.postedThread, m.at)))
      continue;
    const sinceMs = Math.max(0, now.getTime() - m.at.getTime());
    out.push({
      id: m.of,
      rid: m.rid,
      thread: m.thread,
      text: m.text ?? '',
      to: await askedPersonOf(m),
      asked: {
        at: m.at.toISOString(),
        messageId: m.messageId,
        sinceMs,
        ...(sinceMs >= ASKED_NO_ANSWER_AFTER_MS ? { noAnswer: true as const } : {}),
      },
    });
  }
  return out;
}
