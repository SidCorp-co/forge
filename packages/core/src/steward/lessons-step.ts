// The steward reads an owed process lesson's corrections for its errors and the Forge step they name (ISS-2096 c30, c31).

import { REASON_SENTENCE_MAX } from '@forge/contracts/comments';
import { lessonKey } from '@forge/contracts/lessons';
import { z } from 'zod';
import { callFastModelObject } from '../integrations/llm/index.js';
import type { OwedCheck } from '../lessons/index.js';
import { logger } from '../lib/logger.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { noteJudgeMiss } from './lessons-pass-report.js';

const STEP_MAX_TOKENS = 600;
const STEP_CHARS = 300;

export const stepReadingSchema = z.object({
  errors: z.array(z.string()).default([]),
  step: z.string().min(1).max(STEP_CHARS).nullish(),
  reason: z.string().min(1).max(REASON_SENTENCE_MAX),
});
export type StepReading = z.infer<typeof stepReadingSchema>;

export type StepReader = (projectId: string, owed: OwedCheck) => Promise<StepReading | null>;

export const STEP_WORDS =
  "A lesson is knowledge the next agent reads, never an issue. It goes to Forge only where its corrections name a specific Forge step (a door, card, guide, skill or prompt Forge serves) whose fault still needs changing: say that step and what in it is wrong in `step`. Where they correct an agent's own judgement (a check skipped, a read missed, a wrong claim), `step` is null and the lesson stays knowledge.";

export const REPLACED_DRAFT_WORDS =
  'A draft turned down only because a newer version of it replaces it says nothing was wrong; one that says what in it was wrong does, also where it names its replacement.';

export const ERROR_WORDS = `\`errors\` lists the ids of the corrections that say the step's output was wrong. ${REPLACED_DRAFT_WORDS}`;

export function stepPrompt(owed: OwedCheck): string {
  return [
    "You are the project's steward. The approved lesson below keeps being corrected; read its corrections.",
    ERROR_WORDS,
    STEP_WORDS,
    'Always give a one-sentence `reason`.',
    `The lesson: ${lessonKey(owed.number)}: ${owed.sentence}`,
    `The corrections:\n${markUntrusted(
      owed.corrections.map((c) => `- ${c.id} [${c.source}]: ${c.reason}`).join('\n') || '(none)',
      { source: 'the corrections people said' },
    )}`,
  ].join('\n\n');
}

export const modelStepReader: StepReader = async (projectId, owed) => {
  const answer = await callFastModelObject(
    { surface: 'lessons', projectId, what: "a lesson's corrections read for a Forge step" },
    stepPrompt(owed),
    stepReadingSchema,
    { maxTokens: STEP_MAX_TOKENS },
  );
  if (answer.ok) return answer.value;
  noteJudgeMiss(answer.miss, answer.detail);
  logger.warn(
    { projectId, lesson: lessonKey(owed.number), miss: answer.miss, detail: answer.detail },
    "steward: a lesson's corrections were not read for a Forge step",
  );
  return null;
};
