// The status a person in a voiced room is owed within 10 minutes (ISS-1885, REQ-128 BC-6, BC-11): a message
// the master has not answered when its wait passes that mark leaves one record on the thread, so what a
// wait cost is read from data, and the master's owed line says the status is due. Core writes no word of
// the status line itself: the master says, in its own words, what it waits for (a post naming `promise`
// keeps the result owed after the line, `master-promise.ts`). Past two hours the same line says the
// wait is overdue, which core never answers by dropping the message (`master-voice-owed.ts`).

import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { insertAction } from './store.js';

/** How long a message may wait with no visible status. */
export const STATUS_DUE_AFTER_MS = 10 * 60_000;
/** The mark past which a wait is told to the master as overdue, and never dropped. */
export const OVERDUE_AFTER_MS = 2 * 60 * 60_000;

/** The tool a status-due record is written under. */
export const STATUS_DUE_TOOL = 'status_due';

/**
 * Records, once per message, that it waited past the status mark. `owed` are rows of the owed read;
 * answers the ids recorded now. Run again, it records nothing.
 */
export async function recordStatusDue(
  owed: readonly { id: string; sinceMs: number; createdAt?: Date }[],
): Promise<string[]> {
  const late = owed.filter((m) => m.sinceMs >= STATUS_DUE_AFTER_MS);
  if (late.length === 0) return [];
  const ids = late.map((m) => m.id);
  // a record is written after the message it names, so none is older than the oldest of them (ISS-2304 r22)
  const oldest = late.every((m) => m.createdAt)
    ? new Date(Math.min(...late.map((m) => (m.createdAt as Date).getTime())))
    : undefined;
  const had = await db
    .select({ of: sql<string>`${supportActions.input}->>'of'` })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.tool, STATUS_DUE_TOOL),
        oldest ? gte(supportActions.createdAt, oldest) : undefined,
        inArray(sql`${supportActions.input}->>'of'`, ids),
      ),
    );
  const done = new Set(had.map((h) => h.of));
  const rows = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      projectId: supportActions.projectId,
      thread: supportActions.thread,
      conversationId: supportActions.conversationId,
    })
    .from(supportActions)
    .where(
      inArray(
        supportActions.id,
        ids.filter((id) => !done.has(id)),
      ),
    );
  const recorded: string[] = [];
  for (const r of rows) {
    const m = late.find((x) => x.id === r.id);
    await insertAction({
      roomId: r.roomId,
      projectId: r.projectId,
      conversationId: r.conversationId,
      thread: r.thread,
      kind: 'refused',
      actorKind: 'core',
      tool: STATUS_DUE_TOOL,
      input: { of: r.id },
      output: {
        waitingFor: 'an answer in its thread',
        sinceMs: m?.sinceMs ?? STATUS_DUE_AFTER_MS,
        posted: false,
      },
    });
    recorded.push(r.id);
  }
  return recorded;
}
