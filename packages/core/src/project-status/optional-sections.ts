import type { ProjectStatus } from '@forge/contracts/project-status';
import { deployGapOf } from './deploy-gap.js';
import { productDebtOf } from './product-debt.js';
import { unheldRulesOf } from './unheld-rules.js';

/** The sections a status carries only while they hold a finding: the deploy gap, the unheld rules and the product debt. */
export async function optionalSectionsOf(
  projectId: string,
  now: Date,
): Promise<Pick<ProjectStatus, 'deployGap' | 'unheldRules' | 'productDebt'>> {
  const [gap, unheld, debt] = await Promise.all([
    deployGapOf(projectId, now),
    unheldRulesOf(projectId, now),
    productDebtOf(projectId, now),
  ]);
  return {
    ...(gap ? { deployGap: gap } : {}),
    ...(unheld ? { unheldRules: unheld } : {}),
    ...(debt ? { productDebt: debt } : {}),
  };
}
