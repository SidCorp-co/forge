/**
 * Which agreed requirements owe their project master a breakdown (workflow requirement-to-delivery
 * steps `delivery` and `stalled`): the standing's open breakdown task, due or overdue. The box
 * carrying the master reads it on every sweep, so an agree is master work whether or not its
 * requirement.agreed wake was heard, and an overdue one is shown on the next pass.
 */

import { DELIVERING_STATUSES } from '@forge/contracts/requirements';
import { requirementStandingsOf } from './list-rows.js';

export interface OwedBreakdown {
  requirementId: string;
  key: string;
  title: string;
  revision: number;
  dueAt: string;
  overdue: boolean;
}

/**
 * Read from the one requirement standing read (`list-rows.ts:requirementStandingsOf`) the owed read's
 * standings part reads, never a second build of it (ISS-2304).
 */
export async function owedBreakdowns(projectId: string): Promise<OwedBreakdown[]> {
  const delivering = new Set<string>(DELIVERING_STATUSES);
  return (await requirementStandingsOf(projectId))
    .filter((r) => delivering.has(r.status))
    .sort((a, b) => a.reqSeq - b.reqSeq)
    .flatMap((r) => {
      const task = r.standing.tasks.find((t) => t.kind === 'breakdown');
      if (task?.kind !== 'breakdown') return [];
      return [
        {
          requirementId: r.id,
          key: r.key,
          title: r.title,
          revision: task.revision,
          dueAt: task.dueAt,
          overdue: task.overdue,
        },
      ];
    });
}
