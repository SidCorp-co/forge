// What a release record's close leaves unjudged (ISS-2093, FB-1679): neither an unjudged criterion
// nor a decision holds a close (`close-live-unmet.ts`), so the record's answer names each criterion
// of an issue it closed that no judge passed, rather than reading as proven by silence.

import { db } from '../db/client.js';
import { issueDisplayIds, listCriteriaOf } from '../issues/index.js';

/** One closed issue and the numbers of its live criteria whose newest judged verdict is no pass. */
export interface NotJudged {
  id: string;
  key: string;
  criteria: number[];
}

/** Each of `closed` with a live criterion no judge passed, read past a close's own verdict. */
export async function notJudgedOf(closed: readonly string[]): Promise<NotJudged[]> {
  if (closed.length === 0) return [];
  const [criteria, keys] = await Promise.all([
    listCriteriaOf(db, closed, true),
    issueDisplayIds([...closed]),
  ]);
  return closed.flatMap((id) => {
    const open = (criteria.get(id) ?? [])
      .filter((c) => c.latest?.verdict !== 'pass')
      .map((c) => c.n)
      .sort((a, b) => a - b);
    return open.length === 0 ? [] : [{ id, key: keys.get(id) ?? id, criteria: open }];
  });
}
