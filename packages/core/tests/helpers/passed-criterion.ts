import { sql } from 'drizzle-orm';
import { db } from '../../src/db/client.js';
import { replaceCriteria } from '../../src/issues/criteria/service.js';

/**
 * Gives an issue one live criterion with a `pass` on it, the standing a release's close needs
 * (`close-live-unmet.ts:liveUnmetFault`, ISS-1583): a fixture that seeds an `awaiting_release` row
 * by hand calls this, so its close is not refused CLOSE_NO_CRITERIA.
 */
export async function givePassedCriterion(issueId: string, authorUserId: string): Promise<void> {
  await replaceCriteria(issueId, [{ n: 1, statement: 'the change holds on the running build' }]);
  await passCriterionOne(issueId, authorUserId);
}

/** A `pass` on criterion 1 of an issue whose criteria are already written. */
export async function passCriterionOne(issueId: string, authorUserId: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, identity_kind, commit_sha,
                                    author_user_id, author_agency, judge)
    SELECT id, ${issueId}, 'pass', 'held on the running build', 'commit', ${'e'.repeat(40)},
           ${authorUserId}, 'agent', 'qa'
      FROM issue_criteria WHERE issue_id = ${issueId} AND n = 1 AND retired_at IS NULL
  `);
}

/** A release-world row (`fx.insertIssue`) with one live criterion that passed: a release can close it. */
export async function insertLanded(
  fx: {
    insertIssue: (
      status: string,
      note: unknown,
      merged: boolean,
      criteria: string[],
    ) => Promise<string>;
  },
  ownerId: string,
  status = 'awaiting_release',
  note: unknown = { section: 'Skip', userFacing: '-' },
): Promise<string> {
  const id = await fx.insertIssue(status, note, true, ['ok']);
  await passCriterionOne(id, ownerId);
  return id;
}
