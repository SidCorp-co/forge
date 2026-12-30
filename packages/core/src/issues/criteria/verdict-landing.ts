// A commit verdict on an issue whose merge is recorded is held to that landing (ISS-981, catalog-api
// FB-501) or to a build a release carrying the issue shipped (ISS-2276 c55, FB-1732): its landing, a
// later commit holding it, or the exact commit such a release recorded shipping, a hotfix cut on
// another line included. Any other commit judged a revision the issue's work never reached, and the
// weighing (`release-batch/landed-build-holds.ts`) would count it for nothing in silence: an earlier
// commit the landing descends from is one, since a build from before the change never held it, and
// an unrelated build Forge's own landing records placed before the landing (17ad575f on ISS-2282) is
// another. Where no merge is recorded, or the mark names no commit, a commit verdict is taken as
// before: a builder records at its branch commit before it lands (ISS-845).

import { sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { credentialRefusalIn } from '../../lib/credential-refusal.js';
import { commitPlacedOnLanding } from '../commit-placement.js';
import { markedCommitsOf } from '../mark-trail.js';
import { holdingReleaseRunsSql } from '../release-evidence.js';
import type { VerdictRefusal } from './verdict-input.js';

const WHOLE = /^[0-9a-f]{40}$/;

/** The commits the shipped releases holding the issue recorded shipping, each with its version. */
async function shippedHolding(
  tx: Pick<Tx, 'execute'>,
  issue: { id: string; projectId: string },
): Promise<Array<{ commit: string; version: string }>> {
  const rows = (await tx.execute(sql`
    SELECT DISTINCT lower(btrim(r.metadata -> 'finish' ->> 'commit')) AS commit, r.release_version AS version
      FROM pipeline_runs r
     WHERE r.id IN (SELECT h.id FROM (${holdingReleaseRunsSql(sql`${issue.id}`, sql`${issue.projectId}::uuid`)}) h)
       AND r.metadata ->> 'source' = 'release-batch'
       AND r.metadata -> 'finish' ->> 'state' = 'finished'
  `)) as unknown as Array<{ commit: string | null; version: string }>;
  return rows.flatMap((r) =>
    r.commit && WHOLE.test(r.commit) ? [{ commit: r.commit, version: r.version }] : [],
  );
}

/** Why a commit verdict may not be taken against the issue's recorded landing; null where it may. */
export async function offLandingFault(
  tx: Pick<Tx, 'execute'>,
  issue: { id: string; projectId: string },
  criterion: number,
  sha: string,
): Promise<VerdictRefusal | null> {
  const [merged] = (await tx.execute(sql`
    SELECT merged_target AS target FROM issues WHERE id = ${issue.id} AND merged_at IS NOT NULL
  `)) as unknown as Array<{ target: string | null }>;
  if (!merged) return null;
  const landing = (await markedCommitsOf([issue.id], tx)).get(issue.id)?.sha ?? null;
  if (!landing) return null;
  const shipped = await shippedHolding(tx, issue);
  if (shipped.some((s) => s.commit === sha)) return null;
  const placed = await commitPlacedOnLanding(issue.projectId, landing, sha);
  if ('placed' in placed && placed.placed && placed.how !== 'carried') return null;
  const on = merged.target ? ` on \`${merged.target}\`` : '';
  const builds = shipped.map((s) => `\`${s.commit}\` (${s.version})`).join(', ');
  const releases = builds
    ? `, or at the commit a release carrying it shipped: ${builds}`
    : ', or at the commit a release carrying it ships, once one has';
  const counts = `A commit verdict on this issue counts at its landing \`${landing}\` itself, at a later commit${on} that holds it (the build the testing environment or production serves)${releases}`;
  if ('unread' in placed) {
    const refused = credentialRefusalIn(placed.unread);
    if (refused) {
      return {
        code: 'VERDICT_COMMIT_CREDENTIAL_REFUSED',
        criterion,
        path: '/identity/sha',
        detail: `criterion ${criterion}'s verdict names commit \`${sha}\`, and this issue's recorded landing is \`${landing}\`: whether either holds the other was not read, because the source host answered HTTP ${refused.status} to the tracker's read of ${refused.repository}: ${refused.text}. This is a refused credential, not a verdict that places nowhere; record the verdict again once the read answers. Nothing was written.`,
      };
    }
    return {
      code: 'VERDICT_COMMIT_UNPLACED',
      criterion,
      path: '/identity/sha',
      detail: `criterion ${criterion}'s verdict names commit \`${sha}\`, and this issue's recorded landing is \`${landing}\`: whether either holds the other could not be read (${placed.unread}), so it is not taken as one that counts. ${counts}. Nothing was written.`,
    };
  }
  return {
    code: 'VERDICT_COMMIT_OFF_LANDING',
    criterion,
    path: '/identity/sha',
    detail: `criterion ${criterion}'s verdict names commit \`${sha}\`, which neither holds this issue's recorded landing \`${landing}\` nor is a build a release carrying it shipped: it judged a revision the issue's work never reached (an earlier commit the landing descends from, or another line), and would count for nothing. ${counts}. Nothing was written.`,
  };
}
