// The steward's weekly consolidation of kept cases (ISS-1535 c4): once a week, in each project whose
// steward is on, the `case-*` records `caseDuplicateGroups` finds saying the same thing are opened as
// one `simplify` debt for the cleanup run, carrying the `case-consolidation-brief` taught text and the
// groups. The steward reads and proposes, an agent writes: core merges and deletes nothing itself.

import { recordForgeDebt } from '../cleanup/index.js';
import { selectCaseRecordsFromKnowledge, taughtBody } from '../knowledge/index.js';
import { logger } from '../lib/logger.js';
import type { Timer } from '../schedules/index.js';
import { stewardStanceOf } from '../steward/index.js';
import { type CaseRecordRef, caseDuplicateGroups } from './case-reuse.js';

/** The debt's check name: one open consolidation per project, never one per week it stands. */
export const CASE_CONSOLIDATION_CHECK = 'case-duplicates';

export interface CaseConsolidationTally {
  projects: number;
  groups: number;
  opened: number;
}

/** The debt's detail: the brief, then each group by its slugs. */
export function caseConsolidationDetail(brief: string, groups: readonly CaseRecordRef[][]): string {
  const named = groups.map((g, i) => `(${i + 1}) ${g.map((r) => r.slug).join(' + ')}`).join('; ');
  return `${brief} Groups that read alike: ${named}.`;
}

/** The weekly pass: one consolidation debt per project holding duplicate kept cases. */
export async function openCaseConsolidations(): Promise<CaseConsolidationTally> {
  const byProject = new Map<string, CaseRecordRef[]>();
  for (const r of await selectCaseRecordsFromKnowledge()) {
    const held = byProject.get(r.projectId) ?? [];
    held.push({ slug: r.slug, title: r.title, scope: r.scope });
    byProject.set(r.projectId, held);
  }
  const tally: CaseConsolidationTally = { projects: 0, groups: 0, opened: 0 };
  for (const [projectId, records] of byProject) {
    const groups = caseDuplicateGroups(records);
    if (groups.length === 0 || !(await stewardStanceOf(projectId)).enabled) continue;
    tally.projects += 1;
    tally.groups += groups.length;
    const wrote = await recordForgeDebt({
      projectId,
      item: {
        kind: 'simplify',
        check: CASE_CONSOLIDATION_CHECK,
        where: 'knowledge case-*',
        detail: caseConsolidationDetail(await taughtBody('case-consolidation-brief'), groups),
        impact: {
          type: 'logic',
          rating: 'low',
          reason:
            'Recorded by the steward from the kept cases: twins hand a later turn the same record twice.',
        },
      },
    });
    if (wrote) tally.opened += 1;
  }
  return tally;
}

/** The pass as core's timer, Mondays 04:40 UTC, registered in `timer-registry.ts:stewardTimers`. */
export const caseConsolidationTimer: Timer = {
  kind: 'cluster',
  name: 'case-consolidation',
  cron: '40 4 * * 1',
  run: async () => {
    const r = await openCaseConsolidations();
    if (r.opened > 0) logger.info(r, 'case-consolidation: opened');
  },
};
