// A record over issues that hold no criteria closes nothing (ISS-1880). A release closes an issue
// only over a live criterion (`issues/close-live-unmet.ts` CLOSE_NO_CRITERIA, ISS-1583), so a record
// whose every open issue has none would still cut a version, end `failed`, and leave each issue in the
// next draft, which a project with no production cannot settle live. It is refused here by name,
// before anything is cut, naming each issue and the one door that ends it: the one criteria add after
// landing (`issues/criteria/late-add.ts:lockReading`, ISS-1080).

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { inIds } from '../db/raw-sql.js';
import { rowsPerId } from '../db/read-memo.js';
import { issues } from '../db/schema.js';
import { issueDisplayIds, listCriteriaOf, releasedSql } from '../issues/index.js';
import { refuseRelease } from './refuse.js';

/** The issues of `issueIds` that are not closed and hold no live criterion: what a release cannot close. */
export async function issuesWithoutCriteria(issueIds: readonly string[]): Promise<string[]> {
  if (issueIds.length === 0) return [];
  const rows = await rowsPerId(
    'issuesWithoutCriteria',
    issueIds,
    (ids) =>
      db.select({ id: issues.id, status: issues.status }).from(issues).where(inIds(issues.id, ids)),
    (r) => r.id,
  );
  // one already `closed` is carried as it stands, never closed again
  return bareAmong(rows.filter((r) => r.status !== 'closed').map((r) => r.id));
}

async function bareAmong(open: readonly string[]): Promise<string[]> {
  const held = await listCriteriaOf(db, open);
  return open.filter((id) => (held.get(id) ?? []).length === 0);
}

/** True where a non-empty roster is held entirely by shipped releases already. */
export async function allRecordedEarlier(projectId: string, issueIds: string[]): Promise<boolean> {
  if (issueIds.length === 0) return false;
  const rows = (await db.execute(sql`
    SELECT count(*)::int AS open FROM issues i
     WHERE i.project_id = ${projectId} AND i.id IN (${sql.join(
       issueIds.map((id) => sql`${id}`),
       sql`, `,
     )})
       AND NOT ${releasedSql(sql`i.id`, sql`${projectId}`)}`)) as unknown as Array<{
    open: number;
  }>;
  return rows[0]?.open === 0;
}

/**
 * The issues of `issueIds` that a shipped release recorded the landing of and left unclosed (its
 * roster lists them under `rosterUnclosed`), and that still hold no criteria: what a record cannot
 * close, so recording the landing again is refused (ISS-1880).
 */
export async function recordedButBare(
  projectId: string,
  issueIds: readonly string[],
): Promise<string[]> {
  return recordedOf(projectId, await issuesWithoutCriteria(issueIds));
}

/** {@link recordedButBare} of rows a read holds with their status, which it need not ask again (ISS-2304). */
export async function recordedButBareAmong(
  projectId: string,
  rows: readonly { id: string; status: string }[],
): Promise<string[]> {
  const open = rows.filter((r) => r.status !== 'closed').map((r) => r.id);
  return recordedOf(projectId, await bareAmong(open));
}

async function recordedOf(projectId: string, bare: readonly string[]): Promise<string[]> {
  if (bare.length === 0) return [];
  const rows = (await db.execute(sql`
    SELECT i.id::text AS id FROM issues i
     WHERE i.project_id = ${projectId} AND i.id IN (${sql.join(
       bare.map((id) => sql`${id}`),
       sql`, `,
     )})
       AND EXISTS (
         SELECT 1 FROM pipeline_runs r
          WHERE r.project_id = ${projectId}
            AND r.release_version IS NOT NULL
            AND r.release_released_at IS NOT NULL
            AND (r.release_roster -> 'issueIds') @> to_jsonb(i.id::text)
            AND (r.release_roster -> 'rosterUnclosed') @> to_jsonb(i.id::text))`)) as unknown as Array<{
    id: string;
  }>;
  return rows.map((r) => r.id);
}

/**
 * The issues a draft owes criteria for (ISS-1880): where every issue it holds is recorded under an
 * earlier release (closed there, or left unclosed there) and at least one cannot close for want of
 * criteria. Null where the draft holds something no release records, or nothing waits on criteria.
 */
export async function draftOwesCriteria(
  projectId: string,
  issueIds: string[],
): Promise<string[] | null> {
  const owed = await recordedButBare(projectId, issueIds);
  if (owed.length === 0) return null;
  const rest = issueIds.filter((id) => !owed.includes(id));
  if (rest.length > 0 && !(await allRecordedEarlier(projectId, rest))) return null;
  return owed;
}

/** What is true of a draft that owes criteria: an earlier release records it, and the door that closes it. */
export async function criteriaOwedSentence(owed: readonly string[]): Promise<string> {
  const shown = await issueDisplayIds([...owed]);
  const each = owed.map((id) => `${shown.get(id) ?? id} (\`PUT /api/issues/${id}/criteria\`)`);
  return `An earlier release already records the landing of every issue this draft holds; ${each.join(', ')} ${owed.length === 1 ? 'is' : 'are'} left unclosed because ${owed.length === 1 ? 'it holds' : 'they hold'} no criteria, and a release closes an issue only over a live criterion. Add the criteria through the criteria add after landing (\`PUT /api/issues/:id/criteria\` { "criteria": [{ "statement": "<what a person can check>" }] }, taken once per issue by the run holding it), judge each on the running build, and the next record closes it. Recording the landing again is refused.`;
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
