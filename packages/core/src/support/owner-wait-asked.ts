// ISS-2282 c47: an ask of a wait is on record in the owner's thread where a master post there names its question
// in `asks`, or the wait's record cites a master post there by its chat message id; any other cited id is no ask.

import { questionDecisionId } from '@forge/contracts/needs-you-decisions';
import { and, desc, eq, gt, inArray, notInArray, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { reasonedDecisionsOn } from '../issues/index.js';
import { citedChatIds } from '../lib/chat-ids.js';
import { questionAsksOf } from '../questions/index.js';
import { MASTER_POST } from './thread-answer.js';

export interface OwnerAsked {
  at: string;
  messageId: string;
  replied: boolean;
}

const questionIdOf = (waitId: string): string | null => {
  const prefix = questionDecisionId('');
  return waitId.startsWith(prefix) ? (waitId.slice(prefix.length).split('#')[0] ?? null) : null;
};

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
