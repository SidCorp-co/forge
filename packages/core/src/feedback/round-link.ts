/**
 * The feedback a spec, plan or design issue carries is carried by the build rounds filed from it
 * (ISS-1818). A live item routed to issues, triaged because its only closed delivery is such a spec
 * (`standing-carrier.ts:issuePhaseOf`), takes a new round as one more carrier, so the request is not
 * read as delivered by the spec alone. Reached by the issue kernel through its port
 * (`issues/round-feedback-link.ts`), since issues imports no feedback.
 */

import { requirementKey } from '@forge/contracts/requirements';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { issues } from '../db/schema.js';
import { feedback, feedbackRouteIssues } from '../db/schema-feedback.js';
import { requirements } from '../db/schema-requirements.js';
import { SPEC_ISSUE_CATEGORIES } from '../lib/spec-issue.js';

/** The feedback ids the new round `issueId` joined, one per item that one of `specIds` carries. */
export async function joinRoundToSpecFeedback(
  tx: Tx,
  projectId: string,
  issueId: string,
  specIds: readonly string[],
): Promise<string[]> {
  if (specIds.length === 0) return [];
  const carriedBySpec = await tx
    .selectDistinct({ feedbackId: feedbackRouteIssues.feedbackId })
    .from(feedbackRouteIssues)
    .innerJoin(issues, eq(issues.id, feedbackRouteIssues.issueId))
    .innerJoin(feedback, eq(feedback.id, feedbackRouteIssues.feedbackId))
    .where(
      and(
        inArray(feedbackRouteIssues.issueId, [...specIds]),
        eq(issues.projectId, projectId),
        sql`lower(btrim(coalesce(${issues.category}, ''))) IN (${sql.join(
          SPEC_ISSUE_CATEGORIES.map((c) => sql`${c}`),
          sql`, `,
        )})`,
        eq(feedback.projectId, projectId),
        eq(feedback.route, 'issue'),
        eq(feedback.status, 'triaged'),
      ),
    );
  if (carriedBySpec.length === 0) return [];
  await tx
    .insert(feedbackRouteIssues)
    .values(carriedBySpec.map((f) => ({ feedbackId: f.feedbackId, issueId })))
    .onConflictDoNothing();
  return carriedBySpec.map((f) => f.feedbackId);
}

/** REQ-133 BC-8: an agent's feature issue names the Feedback it serves; it is linked where the item is live and routed to issues. */
export async function linkIssueToFeedback(
  tx: Tx,
  projectId: string,
  issueId: string,
  fbSeq: number,
): Promise<string | null> {
  const [item] = await tx
    .select({ id: feedback.id })
    .from(feedback)
    .where(
      and(
        eq(feedback.projectId, projectId),
        eq(feedback.fbSeq, fbSeq),
        eq(feedback.route, 'issue'),
        eq(feedback.status, 'triaged'),
      ),
    )
    .limit(1);
  if (!item) return null;
  await tx
    .insert(feedbackRouteIssues)
    .values({ feedbackId: item.id, issueId })
    .onConflictDoNothing();
  return item.id;
}

/** The key of the requirement the live item `fbSeq` was routed to as a new one, which its issue is filed against; null where none. */
export async function routedRequirementOf(
  tx: Tx,
  projectId: string,
  fbSeq: number,
): Promise<string | null> {
  const [row] = await tx
    .select({ seq: requirements.reqSeq })
    .from(feedback)
    .innerJoin(requirements, eq(requirements.id, feedback.routedRequirementId))
    .where(
      and(
        eq(feedback.projectId, projectId),
        eq(feedback.fbSeq, fbSeq),
        eq(feedback.route, 'new_requirement'),
        eq(requirements.projectId, projectId),
      ),
    )
    .limit(1);
  return row ? requirementKey(row.seq) : null;
}
