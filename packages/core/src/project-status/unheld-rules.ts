import type { StatusUnheldRules } from '@forge/contracts/project-status';
import { ruleLedgerCheck, unheldRules } from '@forge/contracts/rule-card';
import { readLedgerRules } from '../knowledge/index.js';
import { ruleCheckOf } from '../support/index.js';

/** The rules of a project with no spec card (ISS-1539, REQ-117 BC-1), as the status says them, every one named (ISS-1539: a count with no way to the rest is the defect); undefined where every rule holds one. */
export async function unheldRulesOf(
  projectId: string,
  now: Date,
): Promise<StatusUnheldRules | undefined> {
  const rules = await readLedgerRules(projectId);
  const unheld = unheldRules(rules);
  if (unheld.length === 0) return undefined;
  return {
    asOf: now.toISOString(),
    checked: await ruleCheckOf(projectId, ruleLedgerCheck(rules)),
    count: unheld.length,
    total: rules.length,
    rules: unheld,
    detail: `${unheld.length} of ${rules.length} rules hold no spec card, so only a prompt line or a memory holds them: write each one's card (violation, sensor, level, threshold, red test, owner) on its rule entry; an org ruling takes its card from a project entry written under its slug.`,
  };
}
