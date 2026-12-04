import type { ProjectStatus } from '@forge/contracts/project-status';
import { caseMeasuresOf } from './case-measures.js';
import { deployGapOf } from './deploy-gap.js';
import { productDebtOf } from './product-debt.js';
import { unheldRulesOf } from './unheld-rules.js';

/** The sections a status carries only while they hold a finding: the deploy gap, the unheld rules and the product debt. */
export async function optionalSectionsOf(
  projectId: string,
  now: Date,
  since: Date,
): Promise<Pick<ProjectStatus, 'deployGap' | 'unheldRules' | 'productDebt' | 'cases'>> {
  const [gap, unheld, debt, cases] = await Promise.all([
    deployGapOf(projectId, now),
    unheldRulesOf(projectId, now),
    productDebtOf(projectId, now),
    caseMeasuresOf(projectId, since, now),
  ]);
  return {
    ...(gap ? { deployGap: gap } : {}),
    ...(unheld ? { unheldRules: unheld } : {}),
    ...(debt ? { productDebt: debt } : {}),
    ...(cases ? { cases } : {}),
  };
}
