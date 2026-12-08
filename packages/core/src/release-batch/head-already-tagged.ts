// A cut whose head production builds is already tagged or shipped by a release before it (ISS-1616, ISS-1629).
//
// Nothing of a roster can ship under such a head: the commit the previous release tagged is the
// commit the cut would build, so the run would start, find nothing past its base, and end empty
// (sid-growth 0.49.0, 0.52.0, 0.54.0). The door refuses it by name before any run exists, naming
// the tag that holds the head. The previous release's tag is read from Forge's own rows; the head
// is read only where that release holds a tag, and a head nobody could read refuses nothing: the
// run's own range report reads it again, so an unread head is never taken for a tagged one.

import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pipelineRuns } from '../db/schema.js';
import { refuseRelease } from './refuse.js';
import { shippedInOwed } from './shipped-in.js';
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
  const head = await productionHead.read(projectId);
  if ('why' in head) return;
  // every issue this cut names is already held by a shipped release: more landed work is no way on
  // (ISS-1671), the roster of that release is to be corrected
  const owed = issueIds.length > 0 ? await shippedInOwed(projectId, issueIds) : new Map();
  const allLive = issueIds.length > 0 && issueIds.every((id) => owed.has(id));
  if (tagged && on !== null && head.sha === on) {
    if (allLive) throw allLiveRefusal(projectId, previous.version, head, issueIds.length);
    throw refuseRelease(
      'RELEASE_HEAD_ALREADY_TAGGED',
      `The head production builds, ${head.sha.slice(0, 7)} of \`${head.branch}\`, is already tagged \`${tagged.name}\` by the release before this one (${previous.version}), so a release cut now has nothing past it to ship and no run was started. Where a roster issue's work is in ${previous.version}, its agent records it: POST /api/projects/${projectId}/shipped-in-records { issueId, version: "${previous.version}", evidence }. Otherwise land the work this roster waits on, then cut again.`,
    );
  }
  const holder = [...shipped].reverse().find((r) => r.commit === head.sha);
  if (!holder) return;
  if (allLive) throw allLiveRefusal(projectId, holder.version, head, issueIds.length);
  throw refuseRelease(
    'RELEASE_HEAD_ALREADY_SHIPPED',
    `The head production builds, ${head.sha.slice(0, 7)} of \`${head.branch}\`, is the commit release ${holder.version} already shipped, so a release cut now has nothing past it to ship and no run was started; the issues this call names would be claimed into a new draft and ${holder.version} would stay without them. Where their work is in ${holder.version}, each issue's agent records it: POST /api/projects/${projectId}/shipped-in-records { issueId, version: "${holder.version}", evidence }. Otherwise land the work this roster waits on, then cut again.`,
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
