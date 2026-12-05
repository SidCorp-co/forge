// A cut whose head production builds is already tagged by the release before it (ISS-1616).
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
import { releaseTagOf } from './release-tag-record.js';
import { shippedReleaseRuns } from './shipped-releases.js';
import { productionHead } from './sweep-head.js';

/** Refuse the cut when the production head is the commit the previous shipped release tagged. */
export async function assertHeadNotTagged(projectId: string): Promise<void> {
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
  if (!tagged || on === null) return;
  const head = await productionHead.read(projectId);
  if ('why' in head || head.sha !== on) return;
  throw refuseRelease(
    'RELEASE_HEAD_ALREADY_TAGGED',
    `The head production builds, ${head.sha.slice(0, 7)} of \`${head.branch}\`, is already tagged \`${tagged.name}\` by the release before this one (${previous.version}), so a release cut now has nothing past it to ship and no run was started. Land the work this roster waits on, then cut again.`,
  );
}
