/**
 * A landing record names a commit, and a commit it names must hold what the record lands (ISS-1827).
 * sidchat's 0.15.0 record named a commit holding none of its issues, and because an issue's landing
 * is the newest record naming it (`landed-build.ts:recordedLandings`), the record replaced the correct
 * landing of 0.4.0 with a build that did not contain the work, and verdicts were weighed on it.
 *
 * Per issue, the commit must hold (1) the issue's recorded merge mark, and (2) the landing an earlier
 * record already gave it, so a later record never re-points a landing to a commit that lacks it.
 * Each miss is refused by name with the issue, the mark or landing, and the commit. Where nobody can
 * say whether the commit holds it (no source host, an unreachable one, a box silent) the record is
 * refused too, naming that: send the record without `commit`, which names no build and re-points
 * nothing, or restore the reader. A guess is never recorded.
 */

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { uuidArray } from '../db/raw-sql.js';
import { RefusalError } from '../lib/refusal.js';
import { type AncestryPair, pairKey } from '../runners/index.js';
import { RELEASE_RECORD_SOURCE } from './claim-conflicts.js';
import { ancestryOf, type JudgedBuildDeps } from './judged-build.js';
import { LANDED_VERIFICATION } from './landed-build.js';

const short = (sha: string) => sha.slice(0, 12);

export interface ContainmentIssue {
  id: string;
  /** The issue's recorded merge mark: the commit Forge observed, else the one its current mark claims. */
  mark: string | null;
}

const WHOLE = /^[0-9a-f]{40}$/;

/**
 * The commit of each issue's newest earlier landing record, whatever the issue's status now: an
 * issue reopened since keeps the landing a record gave it, and a new record must not replace it.
 */
async function earlierLandings(
  projectId: string,
  issueIds: readonly string[],
): Promise<Map<string, string>> {
  const rows = (await db.execute(sql`
    SELECT DISTINCT ON (a.id) a.id::text AS id, r.metadata ->> 'commit' AS commit
      FROM unnest(${uuidArray(issueIds)}) AS a(id)
      JOIN pipeline_runs r ON r.project_id = ${projectId}::uuid
       AND r.metadata ->> 'source' = ${RELEASE_RECORD_SOURCE}
       AND r.metadata ->> 'verification' = ${LANDED_VERIFICATION}
       AND r.metadata -> 'issueIds' ? (a.id::text)
       AND r.metadata ->> 'commit' ~ '^[0-9a-f]{40}$'
     ORDER BY a.id, r.started_at DESC
  `)) as unknown as Array<{ id: string; commit: string }>;
  return new Map(rows.filter((r) => WHOLE.test(r.commit)).map((r) => [r.id, r.commit]));
}

/** Refuses, naming each issue, where `commit` does not hold its mark or its earlier landing. */
export async function refuseCommitNotHolding(
  projectId: string,
  commit: string,
  issues: readonly ContainmentIssue[],
  shown: ReadonlyMap<string, string>,
  deps?: Pick<JudgedBuildDeps, 'ancestry'>,
): Promise<void> {
  const earlier = await earlierLandings(
    projectId,
    issues.map((i) => i.id),
  );
  const asks = issues.flatMap((i) => {
    const key = shown.get(i.id) ?? i.id;
    const out: Array<{ code: 'MARK' | 'LANDING'; key: string; build: string }> = [];
    if (i.mark) out.push({ code: 'MARK', key, build: i.mark });
    const before = earlier.get(i.id);
    if (before) out.push({ code: 'LANDING', key, build: before });
    return out;
  });
  if (asks.length === 0) return;
  const pairs: AncestryPair[] = asks.map((a) => ({ commit: a.build, release: commit }));
  const answers = await ancestryOf(projectId, pairs, deps);

  const refusals: Array<{ code: string; path: string; detail: string }> = [];
  for (const a of asks) {
    const answer = answers.get(pairKey({ commit: a.build, release: commit }));
    if (answer === true) continue;
    const what =
      a.code === 'MARK'
        ? `${a.key}'s merge mark \`${a.build}\``
        : `${a.key}'s earlier landing \`${a.build}\``;
    if (answer === false) {
      refusals.push({
        code:
          a.code === 'MARK'
            ? 'RELEASE_RECORD_COMMIT_LACKS_MARK'
            : 'RELEASE_RECORD_COMMIT_LACKS_LANDING',
        path: '/commit',
        detail:
          a.code === 'MARK'
            ? `\`${commit}\` does not contain ${what}, so it cannot be the commit ${a.key} landed at: name a commit that holds it (\`git merge-base --is-ancestor ${short(a.build)} <commit>\`), or correct the mark first. Nothing was written.`
            : `\`${commit}\` does not contain ${what}, which a record already gave it and which stays: re-recording it at a commit that lacks it would replace a correct landing. Name a commit that holds \`${short(a.build)}\`. Nothing was written.`,
      });
    } else {
      refusals.push({
        code: 'RELEASE_RECORD_ANCESTRY_UNREAD',
        path: '/commit',
        detail: `whether \`${commit}\` contains ${what} could not be read (${answer?.unread ?? 'the ancestry reader gave no answer'}), and a landing is never recorded on a guess: restore the project's source host or its box checkout and send it again, or record the landing without \`commit\`, which names no build. Nothing was written.`,
      });
    }
  }
  if (refusals.length > 0) throw new RefusalError(refusals, 'RELEASE_REFUSED');
}
