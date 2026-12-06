import type { Owed } from './owed.js';

/**
 * What a master's credential can act on now (ISS-1632): an item that waits on a permission the master
 * lacks (a proposed triage it cannot accept, it holds no suggestions.approve) or that is the owner's
 * to decide (a rule with no spec card, held up by an org-level template) is not master work. It is
 * counted in no placement, digest or wake; the owner reads it on its own line and thread.
 */
export function actionableOwed(owed: Owed): Owed {
  return {
    ...owed,
    triages: owed.triages.filter((t) => !t.proposed || (t.act ?? 'accept') === 'accept'),
    ruleFindings: [],
  };
}
