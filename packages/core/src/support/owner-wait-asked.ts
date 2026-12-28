// Whether a wait on the owner was already put to him in his thread (ISS-2282 c47, FB-1614, FB-1686). The
// hand-over said "he has not been asked here yet" whatever the thread held: sid-sso ISS-35's park cited the
// master's post of the ask (329oq8zDna3BdwZm6), and the facts still told the thread to ask, a second time and
// then a third. An ask is on record where a master post in that thread names the question in `asks`, or where
// the question's words or a decision on its issue cite a master post of that thread by its chat message id,
// a park again after the ask included. A cited id that is no master post of that thread is no ask.

import { questionDecisionId } from '@forge/contracts/needs-you-decisions';
import { and, desc, eq, gt, inArray, notInArray, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { reasonedDecisionsOn } from '../issues/index.js';
import { citedChatIds } from '../lib/chat-ids.js';
import { questionAsksOf } from '../questions/index.js';
import { MASTER_POST } from './thread-answer.js';

/** One ask of a wait on record in the owner's thread. */
export interface OwnerAsked {
  at: string;
  messageId: string;
  /** A member wrote in that thread after the ask. */
  replied: boolean;
}

const questionIdOf = (waitId: string): string | null => {
  const prefix = questionDecisionId('');
  return waitId.startsWith(prefix) ? (waitId.slice(prefix.length).split('#')[0] ?? null) : null;
};

/**
 * The wait's record: its question, the questions of its issue a park again closed unanswered (a park after
 * the ask writes a new one), and the words they and the issue's decisions hold. Another open question is
 * another matter, and an answered one settled its own, so neither one's ask is an ask of this one.
 */
async function recordOfWait(wait: {
  id: string;
  ask: string;
}): Promise<{ questions: string[]; words: string[] }> {
  const words = [wait.ask];
  const questionId = questionIdOf(wait.id);
  if (!questionId) return { questions: [], words };
  const [q] = await db
    .select({ issueId: agentQuestions.issueId })
    .from(agentQuestions)
    .where(eq(agentQuestions.id, questionId))
    .limit(1);
  if (!q) return { questions: [questionId], words };
  const kin = await db
    .select({ id: agentQuestions.id, steps: agentQuestions.steps })
    .from(agentQuestions)
    .where(
      q.issueId
        ? or(
            eq(agentQuestions.id, questionId),
            and(
              eq(agentQuestions.issueId, q.issueId),
              notInArray(agentQuestions.status, ['open', 'answered']),
            ),
          )
        : eq(agentQuestions.id, questionId),
    );
  for (const k of kin)
    for (const step of k.steps ?? []) words.push(step.prompt ?? '', step.plain ?? '');
  if (q.issueId)
    for (const d of await reasonedDecisionsOn([q.issueId]))
      words.push(d.decision ?? '', d.why, d.condition ?? '');
  return { questions: [...new Set([questionId, ...kin.map((k) => k.id)])], words };
}

async function repliedSince(rid: string, thread: string, at: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        gt(supportActions.createdAt, at),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return Boolean(row);
}

/**
 * The first ask of `wait` on record in thread `thread` of room `rid`, by a master post of `projectId`, or
 * null where none is: neither named in `asks` there nor cited by the wait's record as a post there.
 */
export async function ownerAskedIn(
  projectId: string,
  wait: { id: string; ask: string },
  at: { rid: string; thread: string },
): Promise<OwnerAsked | null> {
  const found: { at: Date; messageId: string }[] = [];
  const record = await recordOfWait(wait);
  for (const named of (await questionAsksOf(record.questions)).values())
    if (named.rid === at.rid && named.thread === at.thread)
      found.push({ at: new Date(named.at), messageId: named.messageId });
  const cited = citedChatIds(record.words.join('\n'));
  if (cited.length > 0) {
    const posts = await db
      .select({ at: supportActions.createdAt, messageId: supportActions.externalId })
      .from(supportActions)
      .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
      .where(
        and(
          eq(supportActions.tool, MASTER_POST),
          inArray(supportActions.externalId, cited),
          eq(supportRooms.rid, at.rid),
          eq(supportActions.thread, at.thread),
          sql`COALESCE(${supportActions.input}->>'for', ${supportActions.projectId}::text) = ${projectId}`,
        ),
      );
    for (const p of posts) if (p.messageId) found.push({ at: p.at, messageId: p.messageId });
  }
  const first = found.sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  if (!first) return null;
  return {
    at: first.at.toISOString(),
    messageId: first.messageId,
    replied: await repliedSince(at.rid, at.thread, first.at),
  };
}
