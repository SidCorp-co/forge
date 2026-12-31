// ISS-2400 c5: a question is put to one person at a time, in any room, until that ask is settled or expires.

import { and, eq, inArray } from 'drizzle-orm';
import { conversationAsks } from '../db/schema-conversation-tree.js';
import { agentQuestions } from '../db/schema-questions.js';
import type { Executor } from './db-executor.js';
import { outstandingDetail, when } from './tree-ask-point.js';
import { refuse, type TreeOutcome } from './tree-shared.js';

export async function questionHeld(
  tx: Executor,
  question: string | undefined,
  projectId: string,
  conversationId: string,
): Promise<TreeOutcome<never> | null> {
  if (!question) return null;
  const [q] = await tx
    .select({ projectId: agentQuestions.projectId, status: agentQuestions.status })
    .from(agentQuestions)
    .where(eq(agentQuestions.id, question))
    .limit(1);
  if (!q || q.projectId !== projectId || q.status !== 'open') {
    const why = !q
      ? 'is no question Forge holds'
      : q.projectId !== projectId
        ? "is another project's question"
        : `is ${q.status}, no longer open`;
    return refuse(
      'TREE_QUESTION_NOT_ASKABLE',
      '/question',
      `question ${question} ${why}: an ask names only an open question of its own project (the brief's open-questions line lists them), or leaves \`question\` out. Nothing was reserved.`,
    );
  }
  const [earlier] = await tx
    .select()
    .from(conversationAsks)
    .where(
      and(
        eq(conversationAsks.questionId, question),
        inArray(conversationAsks.state, ['reserved', 'sent']),
      ),
    )
    .limit(1);
  if (!earlier) return null;
  const here = earlier.conversationId === conversationId;
  return refuse(
    'TREE_ASK_OUTSTANDING',
    '/question',
    `question ${question} is already put to ${earlier.personLabel ?? 'a person'}: ask ${earlier.id}, ${earlier.state === 'sent' ? `sent at ${when(earlier.sentAt)}` : `reserved at ${when(earlier.reservedAt)} and not yet sent`}, in ${here ? 'this room' : earlier.visibility === 'private' ? 'a one-to-one room' : 'another room'}. It is not put to anyone a second time while that ask is outstanding: wait for the answer. If the earlier ask is dead, settle it withdrawn or expired first with POST /api/conversations/${earlier.conversationId}/tree/asks/${earlier.id}/settle, then ask again.`,
  );
}

export async function conflictRefusal(
  tx: Executor,
  question: string | undefined,
  person: { key: string; label: string | null },
  subjectKey: string,
  at: { projectId: string; conversationId: string },
): Promise<TreeOutcome<never> | null> {
  const onQuestion = await questionHeld(tx, question, at.projectId, at.conversationId);
  if (onQuestion) return onQuestion;
  const [earlier] = await tx
    .select()
    .from(conversationAsks)
    .where(
      and(
        eq(conversationAsks.personKey, person.key),
        eq(conversationAsks.projectId, at.projectId),
        eq(conversationAsks.subjectKey, subjectKey),
        inArray(conversationAsks.state, ['reserved', 'sent']),
      ),
    )
    .limit(1);
  if (!earlier) return null;
  return refuse(
    'TREE_ASK_OUTSTANDING',
    '/subject',
    outstandingDetail(earlier, person.label, at.conversationId, at.projectId),
  );
}
