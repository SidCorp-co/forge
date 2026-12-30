/**
 * The rows the Requirements list reads, each with its areas' names, and whether a runner is bound to
 * the project (FB-77), in the one statement that reads the rows: the list runs on every page load's
 * Needs-you count, once per project, so neither fact is a statement of its own.
 */

import { requirementKey } from '@forge/contracts/requirements';
import { desc, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memoizedRead, rowsPerProject } from '../db/read-memo.js';
import { requirements } from '../db/schema-requirements.js';
import { standingsOf } from './standing-read.js';
import { offerStandings } from './standing-share.js';

export async function listRowsOf(projectId: string) {
  // every project's asks before the quiet point are one read (ISS-1070 r6)
  const held = await rowsPerProject(
    'requirementListRows',
    projectId,
    (ids) =>
      db
        .select({
          row: requirements,
          areaName: sql<string | null>`(SELECT a.name FROM requirement_areas a
                  WHERE a.id = ${requirements.areaId} AND a.project_id = ${requirements.projectId})`,
          proposedAreaName: sql<string | null>`(SELECT a.name FROM requirement_areas a
                  WHERE a.id = ${requirements.proposedAreaId} AND a.project_id = ${requirements.projectId})`,
          runnerBound: sql<boolean>`EXISTS (SELECT 1 FROM runners WHERE project_id = ${requirements.projectId})`,
        })
        .from(requirements)
        .where(inArray(requirements.projectId, [...ids]))
        .orderBy(desc(requirements.reqSeq)),
    (h) => h.row.projectId,
  );
  const areas = new Map<string, string>();
  for (const h of held) {
    if (h.row.areaId && h.areaName !== null) areas.set(h.row.areaId, h.areaName);
    if (h.row.proposedAreaId && h.proposedAreaName !== null) {
      areas.set(h.row.proposedAreaId, h.proposedAreaName);
    }
  }
  return {
    rows: held.map((h) => h.row),
    areas: areas as ReadonlyMap<string, string>,
    runnerBound: held[0]?.runnerBound === true,
  };
}

/**
 */
export function requirementStandingsOf(projectId: string) {
  return memoizedRead(`requirementStandingRows:${projectId}`, () =>
    offerStandings(projectId, async () => {
      const { rows, runnerBound } = await listRowsOf(projectId);
      const standings = await standingsOf(projectId, rows, null, undefined, { runnerBound });
      return rows.flatMap((r) => {
        const standing = standings.get(r.id);
        return standing
          ? [
              {
                id: r.id,
                key: requirementKey(r.reqSeq),
                reqSeq: r.reqSeq,
                title: r.title,
                status: r.status,
                standing,
              },
            ]
          : [];
      });
    }),
  );
}

export function requirementWaitRowsOf(projectId: string) {
  return memoizedRead(`requirementWaitRows:${projectId}`, async () => {
    const { rows, runnerBound } = await listRowsOf(projectId);
    const known = { runnerBound, waitsOnly: true };
    const standings = await standingsOf(projectId, rows, null, undefined, known);
    return rows.flatMap((r) => {
      const s = standings.get(r.id);
      if (!s) return [];
      const standing = { attentionGroup: s.attentionGroup, waitingOn: s.waitingOn, times: s.times };
      return [{ id: r.id, key: requirementKey(r.reqSeq), title: r.title, standing }];
    });
  });
}
