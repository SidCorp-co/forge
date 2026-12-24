/** The older fails each issue's criteria hold, read in one statement for all of them (`landing-fail-history.ts`). */

import { db } from '../db/client.js';
import { liveVerdictsOfIssues } from '../issues/criteria/live-verdicts.js';
import { reopenedAtOf } from '../issues/release-evidence.js';
import { olderFailShas } from './landing-fail-history.js';

/** Each issue's criterion number to its older fail commits (`olderFailShas`). */
export async function olderFailsOf(
  issueIds: readonly string[],
  judgedOnOf: (issueId: string) => string | null,
): Promise<Map<string, Map<number, string[]>>> {
  const [history, reopened] = await Promise.all([
    liveVerdictsOfIssues(db, issueIds),
    reopenedAtOf(db, issueIds),
  ]);
  const out = new Map<string, Map<number, string[]>>();
  for (const [issueId, byCriterion] of history) {
    const per = new Map<number, string[]>();
    for (const [n, all] of byCriterion) {
      const shas = olderFailShas(all, reopened.get(issueId) ?? null, judgedOnOf(issueId));
      if (shas.length > 0) per.set(n, shas);
    }
    out.set(issueId, per);
  }
  return out;
}
