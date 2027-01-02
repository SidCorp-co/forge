// The release holding a draft's head or its residue (ISS-1645, FB-1630) and a landed release's promotion (ISS-1731).

import { releaseReadRuns } from '../pipeline/index.js';
import { readReleasePath } from '../project-config/index.js';
import { headHeldBy, landedAfter, recordedInNoRelease } from './head-already-tagged.js';
import { mergedPromotionOf } from './promotion-standing.js';
import type { Part } from './release-read-views.js';
import { residueOf, residueReleasesOf } from './residue.js';

export async function deploysFromOf(projectId: string): Promise<string | null> {
  const read = await readReleasePath(projectId);
  return read.ok ? (read.path.production?.declaration.deploysFrom ?? null) : null;
}

export async function productionDeclared(projectId: string): Promise<boolean> {
  const read = await readReleasePath(projectId);
  return read.ok ? read.path.production != null : true;
}

/**
 * The shipped releases whose residue is this draft's whole roster, oldest first. Each issue is recorded
 * on the release that left it: naming the oldest for the whole draft sent work landed after its cut
 * to a record that release refuses (ISS-2276 c34, the 0.4.0-dev.1194 draft over 1192 and 1193).
 */
async function residueHeldByOf(
  projectId: string,
  parts: readonly Part[],
): Promise<string[] | null> {
  const draft = parts.find((p) => p.state === 'draft');
  if (!draft || draft.issueIds.length === 0) return null;
  const runs = await releaseReadRuns(projectId);
  const left = new Set(runs.flatMap((r) => residueOf(r.roster)));
  if (!draft.issueIds.every((id) => left.has(id))) return null;
  const residue = await residueReleasesOf(projectId, draft.issueIds);
  const releases = draft.issueIds.map((id) => residue.get(id));
  if (releases.some((r) => r === undefined)) return null;
  const byTime = (releases as { version: string; releasedAt: Date }[]).sort(
    (a, b) => a.releasedAt.getTime() - b.releasedAt.getTime(),
  );
  return [...new Set(byTime.map((r) => r.version))];
}

export async function heldFactsOf(
  projectId: string,
  parts: readonly Part[],
  withHeld: boolean,
): Promise<{
  headHeldBy: string | null;
  residueHeldBy: string[] | null;
  headHeldLate: boolean;
  headHeldRecorded: boolean;
  promotedBy: Map<string, number>;
}> {
  const promotedBy = new Map<string, number>();
  const held = parts.some((p) => p.state === 'draft')
    ? await headHeldBy(projectId, 'records')
    : null;
  const draftIds = parts.filter((p) => p.state === 'draft').flatMap((p) => p.issueIds);
  const [residueHeldBy, headHeldLate, headHeldRecorded] = await Promise.all([
    residueHeldByOf(projectId, parts),
    held ? landedAfter(draftIds, held.cutAt) : false,
    held ? recordedInNoRelease(draftIds) : false,
  ]);
  const facts = {
    headHeldBy: held?.version ?? null,
    residueHeldBy,
    headHeldLate,
    headHeldRecorded,
  };
  if (!withHeld) return { ...facts, promotedBy };
  const deploysFrom = await deploysFromOf(projectId);
  if (deploysFrom !== null) {
    for (const p of parts) {
      if (p.state !== 'landed' || !p.landedOn || !p.releasedAt) continue;
      const n = await mergedPromotionOf(projectId, p.landedOn, deploysFrom, p.releasedAt);
      if (n !== null) promotedBy.set(p.version, n);
    }
  }
  return { ...facts, promotedBy };
}
