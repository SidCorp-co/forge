// The release holding a draft's head or its residue (ISS-1645, FB-1630) and a landed release's promotion (ISS-1731).

import { issueDisplayIds } from '../issues/index.js';
import { releaseReadRuns } from '../pipeline/index.js';
import { readReleasePath } from '../project-config/index.js';
import { headHeldBy, landedAfter, recordedInNoRelease } from './head-already-tagged.js';
import type { ResidueHeld } from './owed-pairs.js';
import { mergedPromotionOf } from './promotion-standing.js';
import type { Part } from './release-read-views.js';
import { residueOf, residueReleasesOf } from './residue.js';
import { closeRefusalHeld } from './unclosed-hold.js';

export async function deploysFromOf(projectId: string): Promise<string | null> {
  const read = await readReleasePath(projectId);
  return read.ok ? (read.path.production?.declaration.deploysFrom ?? null) : null;
}

export async function productionDeclared(projectId: string): Promise<boolean> {
  const read = await readReleasePath(projectId);
  return read.ok ? read.path.production != null : true;
}

async function residueHeldByOf(
  projectId: string,
  parts: readonly Part[],
): Promise<ResidueHeld[] | null> {
  const draft = parts.find((p) => p.state === 'draft');
  if (!draft || draft.issueIds.length === 0) return null;
  const runs = await releaseReadRuns(projectId);
  const left = new Set(runs.flatMap((r) => residueOf(r.roster)));
  if (!draft.issueIds.every((id) => left.has(id))) return null;
  const residue = await residueReleasesOf(projectId, draft.issueIds);
  if (draft.issueIds.some((id) => residue.get(id) === undefined)) return null;
  // each issue keeps the one release holding its own landing (ISS-2276 c7), and the refusal still holding it there (c34)
  const [shown, held] = await Promise.all([
    issueDisplayIds(draft.issueIds),
    closeRefusalHeld(draft.issueIds),
  ]);
  return draft.issueIds
    .map((id) => ({ id, r: residue.get(id) as NonNullable<ReturnType<typeof residue.get>> }))
    .sort(
      (a, b) =>
        a.r.releasedAt.getTime() - b.r.releasedAt.getTime() ||
        (shown.get(a.id) ?? a.id).localeCompare(shown.get(b.id) ?? b.id),
    )
    .map(({ id, r }) => ({
      issueId: id,
      displayId: shown.get(id) ?? id,
      version: r.version,
      refused: held.has(id.toLowerCase()) ? (r.refusedCode ?? 'its close refusal') : null,
    }));
}

export async function heldFactsOf(
  projectId: string,
  parts: readonly Part[],
  withHeld: boolean,
): Promise<{
  headHeldBy: string | null;
  residueHeldBy: ResidueHeld[] | null;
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
