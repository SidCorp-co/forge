// The release holding a draft's head or its residue (ISS-1645, FB-1630) and a landed release's promotion (ISS-1731).

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { SHIPPED_IN_NONE } from '../issues/index.js';
import { releaseReadRuns } from '../pipeline/index.js';
import { readReleasePath } from '../project-config/index.js';
import { headHeldBy, landedAfter } from './head-already-tagged.js';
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

async function residueHeldByOf(projectId: string, parts: readonly Part[]): Promise<string | null> {
  const draft = parts.find((p) => p.state === 'draft');
  if (!draft || draft.issueIds.length === 0) return null;
  const runs = await releaseReadRuns(projectId);
  const left = new Set(runs.flatMap((r) => residueOf(r.roster)));
  if (!draft.issueIds.every((id) => left.has(id))) return null;
  const residue = await residueReleasesOf(projectId, draft.issueIds);
  const releases = draft.issueIds.map((id) => residue.get(id));
  if (releases.some((r) => r === undefined)) return null;
  const [oldest] = releases.sort(
    (a, b) => (a?.releasedAt.getTime() ?? 0) - (b?.releasedAt.getTime() ?? 0),
  );
  return oldest?.version ?? null;
}

/** Every issue here is recorded as shipped in no release since its newest landing (ISS-2279 c29). */
async function recordedInNoRelease(issueIds: readonly string[]): Promise<boolean> {
  if (issueIds.length === 0) return false;
  const rows = (await db.execute(sql`
    SELECT count(*)::int AS n FROM issues i
     WHERE i.id IN (${sql.join(
       issueIds.map((id) => sql`${id}`),
       sql`, `,
     )})
       AND NOT EXISTS (
         SELECT 1 FROM activity_log a
          WHERE a.issue_id = i.id AND a.action = ${SHIPPED_IN_NONE}
            AND a.created_at >= coalesce(i.merged_at, '-infinity'::timestamptz))`)) as unknown as {
    n: number;
  }[];
  return rows[0]?.n === 0;
}

export async function heldFactsOf(
  projectId: string,
  parts: readonly Part[],
  withHeld: boolean,
): Promise<{
  headHeldBy: string | null;
  residueHeldBy: string | null;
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
