/**
 * The workflow an issue builds, as the issue read shows it. The link is a fact, never a gate: an
 * issue is dispatched whatever its workflow's design status says, since a design's review (proposed,
 * approved, returned) holds no work back (REQ-116 BC-4, ISS-1546).
 */

import type { DesignStatus } from '@forge/contracts/design-status';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';

/** The issue read's answer: which workflow it builds and where that design stands; null where it builds none. */
export async function buildsWorkflowOf(issueId: string) {
  const rows = (await db.execute(sql`
    SELECT w.id, w.flow, w.design_status, w.approved_revision, w.document->>'title' AS title
    FROM workflow_builds wb
    JOIN project_workflows w ON w.id = wb.workflow_id
    WHERE wb.issue_id = ${issueId}
    LIMIT 1
  `)) as unknown as Array<Record<string, unknown>>;
  const row = rows[0];
  if (!row) return null;
  return {
    workflowId: String(row.id),
    flow: String(row.flow),
    title: (row.title as string | null) ?? String(row.flow),
    designStatus: (row.design_status as DesignStatus | null) ?? null,
    approvedRevision: row.approved_revision == null ? null : Number(row.approved_revision),
  };
}
