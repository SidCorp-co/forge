import { ANSWER_VIEWS } from '@forge/contracts/projection';
import type { Context } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import type { DesignOutcome } from './design-service.js';
import { type DesignAct, designWriteAnswerOf } from './projection.js';

export const writeView = zValidator(
  'query',
  z.strictObject({ view: z.enum(ANSWER_VIEWS).optional() }),
  invalid('invalid query: view? (summary | full)'),
);

/** A design write answers a summary unless `view=full`; propose keeps full by default because the design page shows its answer as the design it reads (`web-v2 useProposeDesign`). */
export function answerDesign(
  c: Context,
  outcome: DesignOutcome,
  act: DesignAct,
  view: (typeof ANSWER_VIEWS)[number] | undefined,
) {
  if (!outcome.ok) return refused(c, outcome.refusals, 'WORKFLOW_REFUSED');
  const shown = view ?? (act === 'propose' ? 'full' : 'summary');
  return c.json(designWriteAnswerOf(outcome.design, act, shown));
}
