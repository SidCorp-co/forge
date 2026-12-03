import { PROJECT_STATUS_ROWS, type StatusUnheldRules } from '@forge/contracts/project-status';
import { unheldRules } from '@forge/contracts/rule-card';
import { readLedgerRules } from '../knowledge/index.js';

/** The rules of a project with no spec card (ISS-1539, REQ-117 BC-1), as the status says them; undefined where every rule holds one. */
export async function unheldRulesOf(
  projectId: string,
  now: Date,
): Promise<StatusUnheldRules | undefined> {
  const rules = await readLedgerRules(projectId);
  const unheld = unheldRules(rules);
  if (unheld.length === 0) return undefined;
  return {
    asOf: now.toISOString(),
    count: unheld.length,
    total: rules.length,
    rules: unheld.slice(0, PROJECT_STATUS_ROWS),
    detail: `${unheld.length} of ${rules.length} rules hold no spec card, so only a prompt line or a memory holds them: write each one's card (violation, sensor, level, threshold, red test, owner) on its rule entry.`,
  };
}
