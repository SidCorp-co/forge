import type { ProjectStatus } from '@forge/contracts/project-status';
import { deployGapOf } from './deploy-gap.js';
import { unheldRulesOf } from './unheld-rules.js';

/** The sections a status carries only while they hold a finding: the deploy gap and the unheld rules. */
export async function optionalSectionsOf(
  projectId: string,
  now: Date,
): Promise<Pick<ProjectStatus, 'deployGap' | 'unheldRules'>> {
  const [gap, unheld] = await Promise.all([
    deployGapOf(projectId, now),
    unheldRulesOf(projectId, now),
  ]);
  return { ...(gap ? { deployGap: gap } : {}), ...(unheld ? { unheldRules: unheld } : {}) };
}
