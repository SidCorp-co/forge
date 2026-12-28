// The asks a master put to a person whose waiting message is no longer owed (ISS-1985 criteria 4, 6).

import { and, desc, eq, gt, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { answeredSince } from './master-voice-answered.js';
import { ASKED_NO_ANSWER_AFTER_MS, ASKED_TOOL, type AskedOf } from './master-voice-asked.js';
import { askedPersonOf } from './master-voice-asked-person.js';

const OPEN_ASK_LISTED_FOR_MS = 7 * 24 * 3_600_000;

export interface OpenAskOutsideOwed {
  id: string;
  rid: string;
  thread: string;
  text: string;
  to: string | null;
  asked: AskedOf;
}

const uuidOrNull = (text: SQL): SQL =>
  sql`CASE WHEN ${text} ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (${text})::uuid END`;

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
    .leftJoin(waiting, sql`${waiting.id} = ${uuidOrNull(sql`${supportActions.input}->>'of'`)}`)
    .where(
      and(
        eq(supportActions.tool, ASKED_TOOL),
        eq(supportActions.projectId, projectId),
        gt(supportActions.createdAt, new Date(now.getTime() - OPEN_ASK_LISTED_FOR_MS)),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(50);
  const seen = new Set<string>(owedIds);
  const fresh = marks.filter((m) => {
    if (seen.has(m.of)) return false;
    seen.add(m.of);
    return true;
  });
  // each ask read side by side: one after another, every read waited behind the whole owed read (ISS-2304 r11)
  const read = await Promise.all(
    fresh.map(async (m): Promise<OpenAskOutsideOwed | null> => {
      if (await answeredSince({ ...m, projectId })) return null;
      const sinceMs = Math.max(0, now.getTime() - m.at.getTime());
      return {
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
      };
    }),
  );
  return read.filter((a): a is OpenAskOutsideOwed => a !== null);
}
