// The criteria of an issue no verdict has run, and what an agent is told to say of them (ISS-2093
// c14): read by a master's self-audit (`support/reply-audit/self-audit.ts:auditOwnWork`) and by a
// comment that words the issue as passing or ready (`comments/passing-claim.ts`), so both say one thing.

import { standingCriteriaOf } from './criteria-standing.js';

/** The criteria of an issue no verdict has run, and the sentence telling its writer to say so. */
export interface UnrunCriteria {
  criteria: number[];
  say: string;
}

/**
 * The issue's live criteria with no runtime verdict (none, or a skip), a code property's excepted;
 * undefined where every one has one.
 */
export async function unrunCriteriaOf(issueId: string): Promise<UnrunCriteria | undefined> {
  const criteria = (await standingCriteriaOf([issueId])).get(issueId)?.criteria ?? [];
  const unrun = criteria
    .filter((c) => c.class !== 'code_property')
    .filter((c) => !c.verdict || c.verdict.verdict === 'skipped')
    .map((c) => c.criterion)
    .sort((a, b) => a - b);
  if (unrun.length === 0) return undefined;
  const one = unrun.length === 1;
  return {
    criteria: unrun,
    say: `No verdict has run criteri${one ? 'on' : 'a'} ${unrun.join(', ')}: state ${one ? 'it' : 'them'} as unrun. Never word this issue as passing or ready while ${one ? 'it is' : 'they are'}; where you already did, correct what you wrote.`,
  };
}
