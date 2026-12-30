import type { JobType } from '../../db/schema.js';
import { releaseBatchStatePrompt } from './release-batch.js';

const STATE_PROMPTS: Partial<Record<JobType, (projectId?: string) => Promise<string>>> = {
  release_batch: releaseBatchStatePrompt,
};

/** Resolve the built-in state block for a step, read from its taught text, or null when none applies. */
export async function getStatePrompt(
  step: JobType | null | undefined,
  projectId?: string,
): Promise<string | null> {
  const block = step ? STATE_PROMPTS[step] : undefined;
  return block ? block(projectId) : null;
}
