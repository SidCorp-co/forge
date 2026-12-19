// A record over issues that hold no criteria closes nothing (ISS-1880). A release closes an issue
// only over a live criterion (`issues/close-live-unmet.ts` CLOSE_NO_CRITERIA, ISS-1583), so a record
// whose every open issue has none would still cut a version, end `failed`, and leave each issue in the
// next draft, which a project with no production cannot settle live. It is refused here by name,
// before anything is cut, naming each issue and the one door that ends it: the one criteria add after
// landing (`issues/criteria/late-add.ts:lockReading`, ISS-1080).

import { inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';
import { issueDisplayIds, listCriteriaOf } from '../issues/index.js';
import { refuseRelease } from './refuse.js';

/** The issues of `issueIds` that are not closed and hold no live criterion: what a release cannot close. */
export async function issuesWithoutCriteria(issueIds: readonly string[]): Promise<string[]> {
  if (issueIds.length === 0) return [];
  const rows = await db
    .select({ id: issues.id, status: issues.status })
    .from(issues)
    .where(inArray(issues.id, [...issueIds]));
  // one already `closed` is carried as it stands, never closed again
  const open = rows.filter((r) => r.status !== 'closed').map((r) => r.id);
  const held = await listCriteriaOf(db, open);
  return open.filter((id) => (held.get(id) ?? []).length === 0);
}

/** The sentence that names these issues and the door that gives them criteria. */
export async function noCriteriaWay(ids: readonly string[]): Promise<string> {
  const shown = await issueDisplayIds([...ids]);
  const each = ids.map((id) => `${shown.get(id) ?? id} (\`PUT /api/issues/${id}/criteria\`)`);
  return `${each.join(', ')} ${ids.length === 1 ? 'holds' : 'hold'} no criteria, and a release closes an issue only over a live criterion. The one door that ends it is the criteria add after landing, taken once per issue by the run holding it: \`PUT /api/issues/:id/criteria\` { "criteria": [{ "statement": "<what a person can check>" }] }, then judge each on the running build (\`POST /api/issues/:id/verdicts\`).`;
}

/**
 * Refuses a record whose every issue is open and holds no criteria: it could close none of them (an
 * issue already `closed` is carried, so one of those lets the record ship), and would cut a version for
 * nothing. A roster where some issue can close is recorded as before, the rest held as its residue.
 */
export async function refuseRecordNoCriteria(
  roster: readonly string[],
  record: 'landing' | 'release',
): Promise<void> {
  const bare = await issuesWithoutCriteria(roster);
  if (bare.length === 0 || bare.length < roster.length) return;
  throw refuseRelease(
    'RELEASE_RECORD_NO_CRITERIA',
    `This ${record} record would close nothing and cut a version for it: ${await noCriteriaWay(bare)} Nothing was written.`,
    '/issueIds',
  );
}
