// A cut whose head production builds is already tagged or shipped by a release before it (ISS-1616, ISS-1629).
//
// Nothing of a roster can ship under such a head: the commit the previous release tagged is the
// commit the cut would build, so the run would start, find nothing past its base, and end empty
// (sid-growth 0.49.0, 0.52.0, 0.54.0). The door refuses it by name before any run exists, naming
// the tag that holds the head. The previous release's tag is read from Forge's own rows; the head
// is read only where that release holds a tag, and a head nobody could read refuses nothing: the
// run's own range report reads it again, so an unread head is never taken for a tagged one.

import { eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues, pipelineRuns } from '../db/schema.js';
import { readLandingBranches } from '../project-config/index.js';
import { refuseRelease } from './refuse.js';
import { releaseTagOf } from './release-tag-record.js';
import { shippedReleaseRuns } from './shipped-releases.js';
import { productionHead } from './sweep-head.js';

/**
 * Refuse the cut when the production head is a commit a shipped release already holds: the commit the
 * previous release tagged (ISS-1616), or, where the release MR merged first, the commit a shipped
 * release was verified serving (ISS-1629). In the second case the named issues' work is already on
 * production, so a cut would claim them into a new draft with nothing past the head to ship, leaving
 * the release that shipped them with an empty roster. Forge reads no commit to place them: the way on
 * is each issue's agent recording the release that shipped it, or a cut once new work has landed.
 */
/** Whether every issue landed (merged mark) at or before `cutAt`: its work is in the release cut then. */
async function landedBy(issueIds: readonly string[], cutAt: Date): Promise<boolean> {
  if (issueIds.length === 0) return false;
  const rows = await db
    .select({ at: issues.mergedAt })
    .from(issues)
    .where(inArray(issues.id, [...issueIds]));
  return (
    rows.length === issueIds.length &&
    rows.every((r) => r.at !== null && r.at.getTime() <= cutAt.getTime())
  );
}

export async function assertHeadNotTagged(
  projectId: string,
  issueIds: readonly string[] = [],
): Promise<void> {
  const shipped = await shippedReleaseRuns(projectId);
  const previous = shipped.at(-1);
  if (!previous) return;
  const [row] = await db
    .select({ metadata: pipelineRuns.metadata })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, previous.runId))
    .limit(1);
  const tag = releaseTagOf(row?.metadata);
  const tagged = tag && (tag.state === 'tagged' || tag.state === 'owed') ? tag : null;
  const on = tagged?.on ?? tagged?.commit ?? null;
  // ISS-1808: where the release itself promotes landing into production, the production branch sits on
  // the last release's tag until the next release promotes into it, so the head the cut would carry is
  // the landing branch's. A project with no promotion reads the production branch as before.
  const { promoted, defaultBranch } = await readLandingBranches(projectId);
  const landing = promoted !== null && defaultBranch !== null && promoted !== defaultBranch;
  const head = await productionHead.read(projectId, landing ? 'landing' : 'production');
  if ('why' in head) return;
  const headWord = landing
    ? `The head the release would promote into \`${promoted}\`, ${head.sha.slice(0, 7)} of the landing branch \`${head.branch}\``
    : `The head production builds, ${head.sha.slice(0, 7)} of \`${head.branch}\``;
  if (tagged && on !== null && head.sha === on) {
    if (await landedBy(issueIds, previous.cutAt))
      throw allLiveRefusal(projectId, previous.version, head, issueIds.length);
    throw refuseRelease(
      'RELEASE_HEAD_ALREADY_TAGGED',
      `${headWord}, is already tagged \`${tagged.name}\` by the release before this one (${previous.version}), so a release cut now has nothing past it to ship and no run was started. Where a roster issue's work is in ${previous.version}, its agent records it: POST /api/projects/${projectId}/shipped-in-records { issueId, version: "${previous.version}", evidence }. Otherwise land the work this roster waits on, then cut again.`,
    );
  }
  const holder = [...shipped].reverse().find((r) => r.commit === head.sha);
  if (!holder) return;
  if (await landedBy(issueIds, holder.cutAt))
    throw allLiveRefusal(projectId, holder.version, head, issueIds.length);
  throw refuseRelease(
    'RELEASE_HEAD_ALREADY_SHIPPED',
    `${headWord}, is the commit release ${holder.version} already shipped, so a release cut now has nothing past it to ship and no run was started; the issues this call names would be claimed into a new draft and ${holder.version} would stay without them. Where their work is in ${holder.version}, each issue's agent records it: POST /api/projects/${projectId}/shipped-in-records { issueId, version: "${holder.version}", evidence }. Otherwise land the work this roster waits on, then cut again.`,
  );
}

function allLiveRefusal(
  projectId: string,
  v: string,
  head: { sha: string; branch: string },
  n: number,
) {
  return refuseRelease(
    'RELEASE_HEAD_ALREADY_TAGGED',
    `Every issue this cut names (${n}) landed at or before ${v}, which production already serves at ${head.sha.slice(0, 7)} of \`${head.branch}\`, so there is nothing to cut and no run was started, and landing more work would not change that. Record them on ${v} in one call: POST /api/projects/${projectId}/releases/${v}/roster-corrections { issueIds, reason, evidence }.`,
  );
}
