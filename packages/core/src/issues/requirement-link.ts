import { and, eq } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { issues } from '../db/schema.js';
import { portSlot } from '../lib/port-slot.js';
import type { Refusal } from '../lib/refusal.js';

const slot = portSlot<{
  /**
   * The requirement `ref` (REQ-n) names in the project, under the link door's lock and rule, for an
   * issue its create names (`create-service.ts:writeBirth`): its id, `unknown` where the project holds
   * none, or the refusals the link door gives it. Requirements' own, filled at boot (`work-ports.ts`).
   */
  requirementToLink: (
    tx: Tx,
    projectId: string,
    ref: string,
  ) => Promise<{ id: string } | 'unknown' | Refusal[]>;
}>('issues requirement-link', 'provideRequirementLinkPort');
export const provideRequirementLinkPort = slot.provide;
export const requirementToLink = slot.port('requirementToLink');

type PlannedAgainst = {
  plannedRevision: number | null;
};

/** The issue delivers this requirement, planned against the revision named. */
export async function linkIssueToRequirement(
  tx: Tx,
  issueId: string,
  requirementId: string,
  planned: PlannedAgainst,
): Promise<void> {
  await tx
    .update(issues)
    .set({ requirementId, ...planned, updatedAt: new Date() })
    .where(eq(issues.id, issueId));
}

/** The issue's existing plan is recorded as read against the revision named. */
export async function adoptIssuePlan(
  tx: Tx,
  issueId: string,
  planned: PlannedAgainst,
): Promise<void> {
  await tx
    .update(issues)
    .set({ ...planned, updatedAt: new Date() })
    .where(eq(issues.id, issueId));
}

/** The issue no longer delivers this requirement; a link to another one is left alone. */
export async function unlinkIssueFromRequirement(
  issueId: string,
  requirementId: string,
): Promise<void> {
  await db
    .update(issues)
    .set({
      requirementId: null,
      plannedRevision: null,
      updatedAt: new Date(),
    })
    .where(and(eq(issues.id, issueId), eq(issues.requirementId, requirementId)));
}
