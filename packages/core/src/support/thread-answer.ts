// What answers a room thread's request: one definition every reader of "was it answered" shares
// (ISS-1422) — the one-result rule (`thread-requests.ts`), one voice (`one-voice.ts`), the master's
// owed line (`dropped-unanswered.ts`) and the room's day (`room-day.ts`). Before, each kept its own
// copy, so a release-check report read as the owner's answer on the day, and a reply in another
// thread naming the request left it on the owed line.

import { and, desc, eq, isNull, lte, or, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';

/** The tool a master's post is recorded under (`master-post.ts:TOOL`). */
export const MASTER_POST = 'master_post';

/**
 * The record, in a request's own thread, that a reply posted in another thread of the room answered
 * it (ISS-1314): the thread's result, though nothing was posted there.
 */
export const ANSWERED_ELSEWHERE = 'answered_elsewhere';

/** A record that is no report: a report (a release check) answers no one's request (ISS-1417). */
const notAReport = isNull(sql`${supportActions.input}->>'report'`);

/**
 * A `support_actions` row that answers its thread: the room agent's reply, a master's post that is
 * no report (one voice per thread, ISS-1243), or the record of a reply in another thread naming
 * this thread's request (ISS-1314). Rendered over the unaliased `support_actions` table.
 */
export const answersThread: SQL =
  or(
    and(eq(supportActions.kind, 'reply'), eq(supportActions.actorKind, 'session')),
    and(eq(supportActions.kind, 'routed'), eq(supportActions.tool, MASTER_POST), notAReport),
    and(eq(supportActions.kind, 'routed'), eq(supportActions.tool, ANSWERED_ELSEWHERE)),
  ) ?? sql`false`;

/**
 * What closes a fact core recorded for a thread (a result, a check's firing) once it is carried to a
 * master (ISS-1965): every answer `answersThread` knows, and the three that post nothing in the room: the
 * agent's `support.answer_question` (recorded as a routed act of the thread it answered), a check's one
 * `support.check_result` (its own record, in the check's thread) and a case said or resolved from the
 * thread (`case_say`, a resolve being a say that names it). Kept apart from `answersThread` because the
 * one-result rule must not count a check's own result or a case's say as the reply a request is owed.
 */
export const closesCarriedNote: SQL =
  or(
    answersThread,
    and(eq(supportActions.kind, 'routed'), eq(supportActions.tool, 'answer_question')),
    and(eq(supportActions.kind, 'check_result'), eq(supportActions.actorKind, 'session')),
    and(
      eq(supportActions.kind, 'operation'),
      eq(supportActions.actorKind, 'session'),
      eq(supportActions.tool, 'case_say'),
    ),
  ) ?? sql`false`;

/**
 * What settles a member's message for the room-session keeper (ISS-1678): an answer, or the
 * session's stated silence (`silent`, which `routing.ts:decideRouting` also records for a silent
 * decision, so a reacted-to message the session chose to leave is settled). The keeper must not
 * read a settled message as one nobody answered.
 */
export const settlesThread: SQL =
  or(
    answersThread,
    and(eq(supportActions.kind, 'silent'), eq(supportActions.actorKind, 'session')),
  ) ?? sql`false`;

/**
 * When a report was handed to the thread's session, if the last thing handed up to `before` was one
 * (ISS-1685): a master's facts named `report` (the daily review, a release check). A reply made in
 * that turn relays the report and answers no message handed before it, so such a message keeps its
 * wait and its latency unstamped; null where the last hand held anything else, or nothing.
 */
export async function reportHandedAt(
  roomId: string,
  thread: string,
  before: Date,
): Promise<Date | null> {
  const handed = await db
    .select({ at: supportActions.deliveredAt, input: supportActions.input })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        lte(supportActions.deliveredAt, before),
      ),
    )
    .orderBy(desc(supportActions.deliveredAt))
    .limit(20);
  const last = handed[0]?.at;
  if (!last) return null;
  const together = handed.filter((h) => h.at?.getTime() === last.getTime());
  const allReports = together.every((h) =>
    Boolean((h.input as { report?: unknown } | null)?.report),
  );
  return allReports ? last : null;
}

/**
 * Whether a post at `at` can answer a member's message (ISS-2193): only one written after the message
 * was handed to its master (the receiver's placement time; its arrival where none was kept). A post made
 * before the master was handed the message answers some other message, whoever wrote it; the post row
 * records no message it replies to, so this is the per-message bound the record allows.
 */
export function answersMessage(
  at: Date,
  message: { createdAt: Date; handedAt?: Date | undefined },
): boolean {
  const from = Math.max(message.createdAt.getTime(), message.handedAt?.getTime() ?? 0);
  return at.getTime() > from;
}
