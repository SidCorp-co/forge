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

export function answersMessage(
  at: Date,
  message: { createdAt: Date; handedAt?: Date | undefined },
): boolean {
  const from = Math.max(message.createdAt.getTime(), message.handedAt?.getTime() ?? 0);
  return at.getTime() > from;
}

/** A later row of the thread, as far as "does it answer this message" reads it. */
export interface PostRead {
  at: Date;
  tool: string | null;
  /** The message ids a master post names as answered (`input.answers`). */
  answers: readonly string[];
  /** The project that posted: `input.for`, else the row's own project. */
  project: string | null;
}

/**
 * Whether one later row of the thread answers THIS message (ISS-2207). A master's post answers only the
 * messages it names in `answers` and only where it is by a project the message was owed to; it settles no
 * other message of the thread, however much older. Any other answer (the room agent's reply, the record of an
 * answer in another thread) keeps the reading by time, `answersMessage`.
 */
export function postAnswersMessage(
  post: PostRead,
  message: {
    id: string;
    createdAt: Date;
    handedAt?: Date | undefined;
    projects: readonly string[];
  },
): boolean {
  if (!answersMessage(post.at, message)) return false;
  if (post.tool !== MASTER_POST) return true;
  if (!post.answers.includes(message.id)) return false;
  return (
    message.projects.length === 0 ||
    (post.project !== null && message.projects.includes(post.project))
  );
}

/** SQL over the unaliased `support_actions`: the message ids a master post names (`input.answers`), as text. */
export const postAnswersOf: SQL = sql`COALESCE(${supportActions.input}->'answers', '[]'::jsonb)`;
/** SQL over the unaliased `support_actions`: the project a post was made for. */
export const postProjectOf: SQL = sql`COALESCE(${supportActions.input}->>'for', ${supportActions.projectId}::text)`;
export const answersOfRow = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
