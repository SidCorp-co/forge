import { PARK_STATUSES } from '@forge/contracts/issue-machine';
import { db } from '../db/client.js';
import type { IssueStatus } from '../db/schema.js';
import type { WorkStep } from '../db/schema-issue-work-state.js';
import { designCheckOf } from './design-record.js';
import { issueGateOf } from './gates.js';
import { planCheckpointHolds, unplannedForBuild } from './plan-checkpoint.js';

/**
 * The step a move leaves the run at. A claim from the backlog, or a holder's take from draft, starts
 * at triage, from the plan checkpoint or a reopen at build where the issue's design passes the
 * design check, its plan is written against the requirement it delivers (`plan-checkpoint.ts`), and, where gate plan_approval is enforced, the issue passed approved since its plan
 * was last written (`plan-checkpoint.ts`), else at design (issue-lifecycle design-check: nothing
 * else reaches build); a park keeps the step it paused, and its return finds it there; every other
 * status holds no step.
 */
export async function stepAfter(
  issue: { id: string; projectId: string },
  from: IssueStatus,
  to: IssueStatus,
  held: WorkStep | null,
): Promise<WorkStep | null> {
  if (PARK_STATUSES.includes(to)) return held;
  if (to === 'in_progress') {
    if (PARK_STATUSES.includes(from)) return held;
    if (from === 'open' || from === 'draft') return 'triage';
    if (!(await designCheckOf(db, issue)).passed) return 'design';
    const design = await issueGateOf(issue.projectId, 'design_record');
    if (design.mode === 'enforce' && (await unplannedForBuild(db, issue.id, 'build')) !== null) {
      return 'design';
    }
    const gate = await issueGateOf(issue.projectId, 'plan_approval');
    return (await planCheckpointHolds(db, issue.id, gate)) ? 'build' : 'design';
  }
  return null;
}
