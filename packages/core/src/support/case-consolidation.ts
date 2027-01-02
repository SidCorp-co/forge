// Weekly, a project's duplicate kept cases open one `simplify` debt (ISS-1535 c4); core merges and deletes nothing.

import { recordForgeDebt } from '../cleanup/index.js';
import { selectCaseRecordsFromKnowledge, taughtBody } from '../knowledge/index.js';
import { logger } from '../lib/logger.js';
import type { Timer } from '../schedules/index.js';
import { stewardStanceOf } from '../steward/index.js';
import { type CaseRecordRef, caseDuplicateGroups } from './case-reuse.js';

export const CASE_CONSOLIDATION_CHECK = 'case-duplicates';

export interface CaseConsolidationTally {
  projects: number;
  groups: number;
  opened: number;
}

export function caseConsolidationDetail(brief: string, groups: readonly CaseRecordRef[][]): string {
  const named = groups.map((g, i) => `(${i + 1}) ${g.map((r) => r.slug).join(' + ')}`).join('; ');
  return `${brief} Groups that read alike: ${named}.`;
}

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
          reason: 'Read from the kept cases: twins hand a later turn the same record twice.',
        },
      },
    });
    if (wrote) tally.opened += 1;
  }
  return tally;
}

export const caseConsolidationTimer: Timer = {
  kind: 'cluster',
  name: 'case-consolidation',
  cron: '40 4 * * 1',
  run: async () => {
    const r = await openCaseConsolidations();
    if (r.opened > 0) logger.info(r, 'case-consolidation: opened');
  },
};
