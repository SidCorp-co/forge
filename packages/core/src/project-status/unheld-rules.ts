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
    detail: `${unheld.length} of ${rules.length} rules hold no spec card, so only a prompt line or a memory holds them. How a card is written: GET /api/guides/memory-and-knowledge.md, 'A rule's spec card'. A project rule's card goes on its own entry, PUT /api/projects/${projectId}/knowledge/<slug> with \`ruleCard\`; an organization rule's card is written by an org admin, PUT /api/orgs/<orgId>/knowledge/<slug>, and a project write to its slug is refused.`,
  };
}
