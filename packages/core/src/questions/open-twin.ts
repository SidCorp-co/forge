// A question asked again word for word is refused by name: open (ISS-918) or answered (ISS-2092).

import { and, desc, eq, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { agentQuestions, isChoiceStep, type QuestionStep } from '../db/schema-questions.js';

interface Subject {
  projectId: string;
  issueId?: string | undefined;
  requirementId?: string | undefined;
  feedbackId?: string | undefined;
}

async function openTwinOf(
  executor: Pick<Tx, 'select'>,
  input: Subject,
  about: unknown,
  first: QuestionStep,
): Promise<string | null> {
  const same = sameAsk(input, about, first);
  if (!same) return null;
  const [twin] = await executor
    .select({ id: agentQuestions.id })
    .from(agentQuestions)
    .where(and(eq(agentQuestions.status, 'open'), same))
    .limit(1);
  return twin?.id ?? null;
}

function sameAsk(input: Subject, about: unknown, first: QuestionStep) {
  const subject = input.issueId ?? input.requirementId ?? input.feedbackId ?? about ?? null;
  if (subject === null) return null;
  const options = 'options' in first ? first.options : null;
  const needed = 'needed' in first ? first.needed : null;
  return and(
    eq(agentQuestions.projectId, input.projectId),
    sql`${agentQuestions.issueId} IS NOT DISTINCT FROM ${input.issueId ?? null}::uuid`,
    sql`${agentQuestions.requirementId} IS NOT DISTINCT FROM ${input.requirementId ?? null}::uuid`,
    sql`${agentQuestions.feedbackId} IS NOT DISTINCT FROM ${input.feedbackId ?? null}::uuid`,
    sql`${agentQuestions.about} IS NOT DISTINCT FROM ${about === undefined || about === null ? null : JSON.stringify(about)}::jsonb`,
    sql`${agentQuestions.steps} -> 0 ->> 'prompt' = ${first.prompt}`,
    sql`${agentQuestions.steps} -> 0 -> 'options' IS NOT DISTINCT FROM ${options === null ? null : JSON.stringify(options)}::jsonb`,
    sql`${agentQuestions.steps} -> 0 ->> 'needed' IS NOT DISTINCT FROM ${needed}`,
  );
}

async function answeredTwinOf(
  executor: Pick<Tx, 'select'>,
  input: Subject,
  about: unknown,
  first: QuestionStep,
): Promise<{ id: string; detail: string } | null> {
  const same = sameAsk(input, about, first);
  if (!same) return null;
  const [twin] = await executor
    .select({ id: agentQuestions.id, steps: agentQuestions.steps })
    .from(agentQuestions)
    .where(and(eq(agentQuestions.status, 'answered'), same))
    .orderBy(desc(agentQuestions.createdAt))
    .limit(1);
  const step = twin ? [...twin.steps].reverse().find((s) => s.answeredAt) : undefined;
  if (!twin || !step) return null;
  const words = isChoiceStep(step)
    ? (step.chosenText ?? step.options.find((o) => o.id === step.chosenOptionId)?.label)
    : step.answerText;
  const through = step.answeredWith
    ? `over ${step.answeredWith.client?.name ?? 'an API token'}`
    : 'in Forge';
  return {
    id: twin.id,
    detail: `answered at ${step.answeredAt} ${through}${words && !step.sensitive ? `: "${words.slice(0, 200)}"` : ''}`,
  };
}

export async function twinRefusalOf(
  executor: Pick<Tx, 'select'>,
  input: Subject & { agent: boolean },
  about: unknown,
  first: QuestionStep,
): Promise<{ code: 'QUESTION_ALREADY_OPEN' | 'QUESTION_ALREADY_ANSWERED'; detail: string } | null> {
  const open = await openTwinOf(executor, input, about, first);
  if (open) {
    return {
      code: 'QUESTION_ALREADY_OPEN',
      detail: `question ${open} asks this, word for word, and is still open on the same subject: it is not asked twice. Read it (GET /api/questions/${open}) and wait on its answer, or void it before asking again`,
    };
  }
  const settled = input.agent ? await answeredTwinOf(executor, input, about, first) : null;
  return settled
    ? {
        code: 'QUESTION_ALREADY_ANSWERED',
        detail: `question ${settled.id} asked this, word for word, on the same subject and was ${settled.detail}: an answered question is not asked again. Read it (GET /api/questions/${settled.id}) and act on the answer; where something has changed since, ask in words that say what`,
      }
    : null;
}
