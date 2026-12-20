/**
 * ISS-1989 (FB-1052, ISS-1748 criterion 2) — the hold on an issue at `awaiting_release` that holds no
 * live criterion. A release closes an issue only over a live criterion (`CLOSE_NO_CRITERIA`), so the
 * sweep drafts no release around one: it would run its finish into the same refusal and form the next
 * draft around the same row. The hold names the issue's route once, while the row stands bare.
 */

import { issueDisplayIds } from '../issues/index.js';
import type { ReleaseHold } from './hold.js';
import { issuesWithoutCriteria } from './record-no-criteria.js';

export const RELEASE_NO_CRITERIA = 'RELEASE_NO_CRITERIA';

export function noCriteriaHold(issueId: string, key: string): ReleaseHold {
  return {
    code: RELEASE_NO_CRITERIA,
    reason:
      `${key} holds no live acceptance criterion, and a release closes an issue only over one, so ` +
      `no release is drafted around it. Give it criteria from the run holding it ` +
      `(\`PUT /api/issues/${issueId}/criteria\` { "criteria": [{ "statement": "<what a person can check>" }] }), ` +
      'judge each on the running build, and the next draft takes it.',
    owes: 'agent',
    waitingFor: 'acceptance criteria written on the issue',
  };
}

/** Of `ids`, each issue not closed that holds no live criterion, with its display key. */
export async function bareIssuesOf(ids: readonly string[]): Promise<Map<string, string>> {
  const bare = await issuesWithoutCriteria(ids);
  if (bare.length === 0) return new Map();
  const shown = await issueDisplayIds(bare);
  return new Map(bare.map((id) => [id, shown.get(id) ?? id]));
}
