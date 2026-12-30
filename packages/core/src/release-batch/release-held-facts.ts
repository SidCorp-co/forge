// What a project's own release page reads beyond the cheap facts (ISS-1645, ISS-1731): the release
// already holding the head a draft's cut would carry (every read), and the request that promoted a landed
// release's branch. The cross-project reads skip both, since each is a few statements per project.

import { readReleasePath } from '../project-config/index.js';
import { headHeldBy } from './head-already-tagged.js';
import { mergedPromotionOf } from './promotion-standing.js';
import type { Part } from './release-read-views.js';
import { residueReleasesOf } from './residue.js';

/** The branch production deploys from, as the project document declares it; null where it declares no production. */
export async function deploysFromOf(projectId: string): Promise<string | null> {
  const read = await readReleasePath(projectId);
  return read.ok ? (read.path.production?.declaration.deploysFrom ?? null) : null;
}

/** Whether the project declares a production environment at all (ISS-2188); an unreadable path reads as declared, never as a false "not deployed". */
export async function productionDeclared(projectId: string): Promise<boolean> {
  const read = await readReleasePath(projectId);
  return read.ok ? read.path.production != null : true;
}

/** The oldest release that shipped every issue of the draft on its roster and could not close it, or null (FB-1630). */
async function residueHeldByOf(projectId: string, parts: readonly Part[]): Promise<string | null> {
  const draft = parts.find((p) => p.state === 'draft');
  if (!draft || draft.issueIds.length === 0) return null;
  const residue = await residueReleasesOf(projectId, draft.issueIds);
  const releases = draft.issueIds.map((id) => residue.get(id));
  if (releases.some((r) => r === undefined)) return null;
  const [oldest] = releases.sort(
    (a, b) => (a?.releasedAt.getTime() ?? 0) - (b?.releasedAt.getTime() ?? 0),
  );
  return oldest?.version ?? null;
}

export async function heldFactsOf(
  projectId: string,
  parts: readonly Part[],
  withHeld: boolean,
): Promise<{
  headHeldBy: string | null;
  residueHeldBy: string | null;
  promotedBy: Map<string, number>;
}> {
  const promotedBy = new Map<string, number>();
  // a cut no door would take names no act, so every read that places a draft asks the head, from rows
  // the shipped read holds for every project at once; only a draft reads it (ISS-1645)
  const held = parts.some((p) => p.state === 'draft')
    ? await headHeldBy(projectId, 'records')
    : null;
  // only a draft whose head is held would name the head's release; one of residue alone names its own
  const residueHeldBy = held ? await residueHeldByOf(projectId, parts) : null;
  if (!withHeld) return { headHeldBy: held?.version ?? null, residueHeldBy, promotedBy };
  const deploysFrom = await deploysFromOf(projectId);
  if (deploysFrom !== null) {
    for (const p of parts) {
      if (p.state !== 'landed' || !p.landedOn || !p.releasedAt) continue;
      const n = await mergedPromotionOf(projectId, p.landedOn, deploysFrom, p.releasedAt);
      if (n !== null) promotedBy.set(p.version, n);
    }
  }
  return { headHeldBy: held?.version ?? null, residueHeldBy, promotedBy };
}
