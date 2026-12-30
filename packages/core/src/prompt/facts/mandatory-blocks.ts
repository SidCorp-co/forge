import type { JobType } from '../../db/schema.js';
import { driveRulesText, driveToolReferenceText, stepToolReferenceText } from './drive-rules.js';
import { pipelineRulesText } from './registry.js';

/** The rules and the tool reference a step is handed, each read from the taught texts. */
export async function mandatoryPreambleBlocks(
  step: JobType | null,
  projectId?: string,
): Promise<{ pipelineRules: string; toolReference: string }> {
  const drive = step === 'drive';
  const [pipelineRules, toolReference] = await Promise.all([
    drive ? driveRulesText(projectId) : pipelineRulesText(projectId),
    drive ? driveToolReferenceText(projectId) : stepToolReferenceText(projectId),
  ]);
  return { pipelineRules, toolReference };
}
