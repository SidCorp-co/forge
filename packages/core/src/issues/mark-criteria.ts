// ISS-2383: a landing claims the live criteria its mark names; `release-close-unbuilt.ts` reads them at the release.

import type { MergeRefusalCode } from '@forge/contracts/issues';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { logger } from '../lib/logger.js';
import { refuser } from '../lib/refusal.js';
import { unjudgedAtRelease } from './release-close-unbuilt.js';

const refuse = refuser<MergeRefusalCode>('MERGE_MARK_REFUSED');

export function refuseCriteriaOnUnmark(body: { criteria?: readonly number[] | undefined }): void {
  if (body.criteria === undefined) return;
  throw refuse(
    'UNMARK_TAKES_NO_CRITERIA',
    'an unmark withdraws a landing and claims no criterion, so `criteria` is not used: send it on the mark that follows (`POST /api/issues/:id/merge`), or omit it here',
    '/criteria',
  );
}

export async function namedCriteriaOf(
  issueId: string,
  criteria: readonly number[] | undefined,
): Promise<number[]> {
  if (!criteria || criteria.length === 0) return [];
  const named = [...new Set(criteria)].sort((a, b) => a - b);
  const live = (await db.execute(sql`
    SELECT n FROM issue_criteria WHERE issue_id = ${issueId}::uuid AND retired_at IS NULL`)) as unknown as Array<{
    n: number;
  }>;
  const held = new Set(live.map((r) => Number(r.n)));
  const unknown = named.filter((n) => !held.has(n));
  if (unknown.length === 0) return named;
  throw refuse(
    'MARK_CRITERION_UNKNOWN',
    `this issue holds no live criterion ${unknown.map((n) => `c${n}`).join(', ')}, of the ${held.size} it holds (GET /api/issues/${issueId}/criteria): send \`criteria\` as the numbers of the live criteria this landing built, e.g. \`{"criteria":[1,3]}\`. Nothing was written`,
    '/criteria',
  );
}

export async function markClaimsOf(
  issueId: string,
  named: readonly number[],
): Promise<{ named: number[]; unclaimed: number[]; say: string | null } | null> {
  const read = await unjudgedAtRelease(db, issueId, null).catch((err: unknown) => {
    logger.warn({ err, issueId }, 'merge mark: the claims read failed');
    return null;
  });
  if (!read) return null;
  const { unbuilt } = read;
  return {
    named: [...named],
    unclaimed: unbuilt,
    say:
      unbuilt.length === 0
        ? null
        : `${unbuilt.map((n) => `c${n}`).join(', ')} unjudged and claimed by no mark: a release holds this issue at \`awaiting_release\` over them. Claim what this landing built in \`criteria\` on the same call, \`POST /api/issues/${issueId}/merge\` with the same commit and \`"criteria":[${unbuilt.join(',')}]\` (a re-mark adds the claims), or name them in a commit on its range (\`ISS-n c2 c3\`)`,
  };
}
