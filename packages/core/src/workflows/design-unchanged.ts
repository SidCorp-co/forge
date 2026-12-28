// A landed issue that changed none of a design's steps is recorded as such, with its reason, as a core
// decision on the issue; product debt stops counting that design for that issue alone (ISS-2289 c90).

import { DESIGN_UNCHANGED_FIELD } from '@forge/contracts/product-debt';
import { db } from '../db/client.js';
import { resolveIssueRouteRef, writeCoreRecord } from '../issues/index.js';
import { notFound } from '../middleware/route-errors.js';
import { requireDeclaredOn } from '../permissions/index.js';
import { type DesignOutcome, designView, rowIn } from './design-service.js';
import type { WorkflowWriter } from './service.js';
import { lockWorkflows, readWorkflow } from './store.js';

export async function recordUnchangedAs(input: {
  projectId: string;
  id: string;
  actor: WorkflowWriter;
  issue: string;
  reason: string;
}): Promise<DesignOutcome> {
  const { projectId, id, actor } = input;
  await requireDeclaredOn(projectId, actor.userId, 'project.write');
  const issue = await resolveIssueRouteRef(input.issue, projectId, actor.userId);
  if (issue.projectId !== projectId) {
    throw notFound(`issue ${input.issue} is not an issue of project ${projectId}`);
  }
  await db.transaction(async (tx) => {
    await lockWorkflows(tx, projectId);
    const row = await readWorkflow(tx, id);
    if (!row || row.projectId !== projectId) {
      throw notFound(`project ${projectId} holds no workflow ${id}`);
    }
    await writeCoreRecord(tx, {
      issueId: issue.id,
      actor: { type: 'user', id: actor.userId, agency: actor.agency },
      kind: 'decision',
      fields: [
        { key: 'lead', value: `changed no step of workflow ${row.flow}` },
        { key: 'workflow', value: row.flow },
        { key: DESIGN_UNCHANGED_FIELD, value: row.id },
        { key: 'reason', value: input.reason },
      ],
    });
  });
  return { ok: true, design: await designView(await rowIn(projectId, id), actor) };
}
