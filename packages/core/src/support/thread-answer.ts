// What answers a room thread's request: one definition every reader of "was it answered" shares
// (ISS-1422) — the one-result rule (`thread-requests.ts`), one voice (`one-voice.ts`), the master's
// owed line (`dropped-unanswered.ts`) and the room's day (`room-day.ts`). Before, each kept its own
// copy, so a release-check report read as the owner's answer on the day, and a reply in another
// thread naming the request left it on the owed line.

import { and, desc, eq, inArray, isNull, lte, or, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';

export const MASTER_POST = 'master_post';

export const ANSWERED_ELSEWHERE = 'answered_elsewhere';

export const MASTER_SETTLE = 'master_settle';

export const settlesNamedOnly = (tool: string | null): boolean =>
  tool === MASTER_POST || tool === MASTER_SETTLE;

/** A record that is no report: a report (a release check) answers no one's request (ISS-1417). */
const notAReport = isNull(sql`${supportActions.input}->>'report'`);

/**
 * A `support_actions` row that answers its thread: the room agent's reply, a master's post that is
 * no report (one voice per thread, ISS-1243), a reply elsewhere naming this thread's request (ISS-1314),
 * or a master's settle no person reopened (ISS-2288 c43). Rendered over the unaliased `support_actions` table.
 */
export const answersThread: SQL =
  or(
    and(eq(supportActions.kind, 'reply'), eq(supportActions.actorKind, 'session')),
    and(eq(supportActions.kind, 'routed'), eq(supportActions.tool, MASTER_POST), notAReport),
    and(eq(supportActions.kind, 'routed'), eq(supportActions.tool, ANSWERED_ELSEWHERE)),
    and(
      eq(supportActions.kind, 'routed'),
      eq(supportActions.tool, MASTER_SETTLE),
      sql`${supportActions.output}->'reopened' IS NULL`,
    ),
  ) ?? sql`false`;

export const postedAnswer: SQL =
  and(answersThread, sql`${supportActions.tool} IS DISTINCT FROM ${MASTER_SETTLE}`) ?? sql`false`;

export const closesCarriedNote: SQL =
  or(
    answersThread,
    and(eq(supportActions.kind, 'routed'), eq(supportActions.tool, 'answer_question')),
    and(
      eq(supportActions.kind, 'check_result'),
      inArray(supportActions.actorKind, ['session', 'core']),
    ),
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

export interface PostRead {
  at: Date;
  tool: string | null;
  answers: readonly string[];
  project: string | null;
  promised?: boolean;
}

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
  if (!settlesNamedOnly(post.tool)) return true;
  if (post.answers.length > 0) {
    if (!post.answers.includes(message.id)) return false;
    return (
      message.projects.length === 0 ||
      (post.project !== null && message.projects.includes(post.project))
    );
  }
  return post.project !== null && message.projects.includes(post.project);
}

/**
 * Whether `post` settles a message the receiver failed (ISS-2190): `postAnswersMessage`'s rule, plus a
 * master's post that names nothing settling a message when an EARLIER placed message of the thread was
 * voiced to that post's project (`placedProjects`), the carried wait that master answered. A report
 * is no post (`answersThread` leaves it out), so the caller passes only posts that answer a thread.
 * The one definition the receiver's retry reads, over rows it loaded (`receiver-retry.ts`).
 */
export function postSettlesFailed(
  post: PostRead,
  message: { id: string; createdAt: Date; projects: readonly string[] },
  placedProjects: ReadonlySet<string>,
): boolean {
  if (postAnswersMessage(post, message)) return true;
  return (
    post.tool === MASTER_POST &&
    post.project !== null &&
    placedProjects.has(post.project) &&
    answersMessage(post.at, message)
  );
}

/**
 * Whether `post` settles a message on a master's owed list (ISS-2193 c2, c7): a master's post settles ONLY what it
 * names (`answers`), whichever project's master wrote it, unless it makes a `promise`, a status whose result is to
 * come (ISS-2288 c11). A session reply or a reply naming it from another thread settles by time. The caller passes
 * only rows that answer a thread.
 */
export function postSettlesOwed(post: PostRead, message: OwedMessage): boolean {
  return postAcknowledges(post, message) && !(settlesNamedOnly(post.tool) && post.promised);
}

type OwedMessage = { id: string; createdAt: Date; handedAt?: Date | undefined };

/**
 * Whether `post` acknowledges a message (ISS-2327 c3): `postSettlesOwed`'s rule with a promise counting, since a
 * master who names the message and takes the work has acknowledged it though its result is still owed.
 */
export function postAcknowledges(post: PostRead, message: OwedMessage): boolean {
  if (!answersMessage(post.at, message)) return false;
  return !settlesNamedOnly(post.tool) || post.answers.includes(message.id);
}

export const postAnswersOf: SQL = sql`COALESCE(${supportActions.input}->'answers', '[]'::jsonb)`;
export const postPromisedOf: SQL = sql`(${supportActions.input} ? 'promise')`;
export const postProjectOf: SQL = sql`COALESCE(${supportActions.input}->>'for', ${supportActions.projectId}::text)`;
export const answersOfRow = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
export const postReadOf = (r: {
  at: Date;
  tool: string | null;
  named: unknown;
  project: string | null;
  promised?: boolean;
}): PostRead => ({
  at: r.at,
  tool: r.tool,
  answers: answersOfRow(r.named),
  project: r.project,
  promised: Boolean(r.promised),
});
