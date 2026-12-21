// A person's wait the master has put a question about (ISS-1985 criterion 4): the owed line lists a waiting
// message or carried note until a post answers ITS thread, and a master's question to the person is posted
// in another thread (a room's top level takes none, `master-post.ts:postAtTop`), so every pass saw the same
// item overdue and asked again. A post naming the owed item in `asks` records "asked at T, message M" on that
// item's thread; the owed line then shows it as asked and waiting, not NO STATUS LINE YET or OVERDUE, and
// lists it plainly until the person writes in the thread or `ASKED_REMIND_AFTER_MS` passes. Core refuses no
// post for it: the record only says what the master did, and the owed line says so on the next pass.

import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { insertAction } from './store.js';

/** The tool an ask record is written under. */
export const ASKED_TOOL = 'asked_waiting';

/** How long an asked item stays "already asked, waiting" before the owed line lists it as owed again. */
export const ASKED_REMIND_AFTER_MS = 4 * 60 * 60_000;

export interface AskedOf {
  /** ISO 8601 of the ask. */
  at: string;
  /** The chat message the ask went out as. */
  messageId: string | null;
  /** Milliseconds since the ask. */
  sinceMs: number;
}

/**
 * The refusal text for an `asks` naming no waiting message of this project's master, else null. Checked
 * before anything is posted, as `closes` is: the id is the one the owed line named.
 */
export async function asksRefusal(projectId: string, asks: string): Promise<string | null> {
  const [row] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.id, asks),
        eq(supportActions.kind, 'message_in'),
        sql`${supportActions.output}->'voiced'->'projects' @> to_jsonb(${projectId}::text)`,
      ),
    )
    .limit(1);
  return row
    ? null
    : `${asks} is no waiting message of this project's master: name the id its owed line listed as \`asks\`. Nothing was posted.`;
}

/** Records, on the owed item's own thread, that the master asked the person at `messageId`. */
export async function recordAsked(
  projectId: string,
  asks: string,
  messageId: string | null,
): Promise<void> {
  const [row] = await db
    .select({
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      conversationId: supportActions.conversationId,
    })
    .from(supportActions)
    .where(eq(supportActions.id, asks))
    .limit(1);
  if (!row) return;
  await insertAction({
    roomId: row.roomId,
    projectId,
    conversationId: row.conversationId,
    thread: row.thread,
    kind: 'routed',
    actorKind: 'core',
    tool: ASKED_TOOL,
    input: { of: asks },
    output: { messageId },
  });
}

/**
 * Which of the owed rows (`id`, its `rid`, `thread` and time) the master has asked the person about and the
 * person has not answered since, within the reminder time. A member's later message in the thread, on any
 * record of the chat room, ends the wait: it is the person's answer on the record.
 */
export async function askedOf(
  owed: readonly { id: string; rid: string; thread: string }[],
  now: Date = new Date(),
): Promise<Map<string, AskedOf>> {
  const out = new Map<string, AskedOf>();
  if (owed.length === 0) return out;
  const marks = await db
    .select({
      of: sql<string>`${supportActions.input}->>'of'`,
      at: supportActions.createdAt,
      messageId: sql<string | null>`${supportActions.output}->>'messageId'`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.tool, ASKED_TOOL),
        inArray(
          sql`${supportActions.input}->>'of'`,
          owed.map((o) => o.id),
        ),
        gt(supportActions.createdAt, new Date(now.getTime() - ASKED_REMIND_AFTER_MS)),
      ),
    )
    .orderBy(desc(supportActions.createdAt));
  for (const o of owed) {
    const mark = marks.find((m) => m.of === o.id);
    if (!mark) continue;
    const [replied] = await db
      .select({ id: supportActions.id })
      .from(supportActions)
      .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
      .where(
        and(
          eq(supportRooms.rid, o.rid),
          eq(supportActions.thread, o.thread),
          eq(supportActions.kind, 'message_in'),
          eq(supportActions.actorKind, 'member'),
          gt(supportActions.createdAt, mark.at),
        ),
      )
      .limit(1);
    if (replied) continue;
    out.set(o.id, {
      at: mark.at.toISOString(),
      messageId: mark.messageId,
      sinceMs: Math.max(0, now.getTime() - mark.at.getTime()),
    });
  }
  return out;
}
