// A build link made by mistake is removed with a reason (ISS-2335): the row goes, so the design's
// build list, its health, the design handed to the issue's run and product debt stop reading it at
// once, and a core decision on the issue keeps who removed it, when, from which design and why.

import { db } from '../db/client.js';
import { resolveIssueRouteRef, writeCoreRecord } from '../issues/index.js';
import { notFound } from '../middleware/route-errors.js';
import { requireDeclaredOn } from '../permissions/index.js';
import type { DesignRefusal } from './design.js';
import { type DesignOutcome, designView, rowIn } from './design-service.js';
import type { WorkflowWriter } from './service.js';
import { buildOfIssue, lockWorkflows, readWorkflow, unlinkBuild } from './store.js';

export async function unlinkBuildAs(input: {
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
  const refusal = await db.transaction(async (tx): Promise<DesignRefusal | null> => {
    await lockWorkflows(tx, projectId);
    const row = await readWorkflow(tx, id);
    if (!row || row.projectId !== projectId) {
      throw notFound(`project ${projectId} holds no workflow ${id}`);
    }
    const removed = await unlinkBuild(tx, issue.id, id);
    if (!removed) {
      const held = await buildOfIssue(tx, issue.id);
      const other = held ? await readWorkflow(tx, held.workflowId) : null;
      return {
        code: 'WORKFLOW_BUILD_NOT_LINKED',
        path: '/issue',
        detail: held
          ? `${input.issue} is not linked as a build of workflow ${row.flow}: it builds ${other?.flow ?? held.workflowId} (${held.workflowId}); remove that link on its own design, nothing was changed.`
          : `${input.issue} is not linked as a build of workflow ${row.flow}, nor of any other; there is no link to remove, nothing was changed.`,
      };
    }
    await writeCoreRecord(tx, {
      issueId: issue.id,
      actor: { type: 'user', id: actor.userId, agency: actor.agency },
      kind: 'decision',
      fields: [
        { key: 'lead', value: `build link to workflow ${row.flow} removed` },
        { key: 'workflow', value: row.flow },
        { key: 'workflow-id', value: row.id },
        { key: 'linked-at', value: removed.linkedAt.toISOString() },
        { key: 'reason', value: input.reason },
      ],
    });
    return null;
  });
  if (refusal) return { ok: false, refusals: [refusal] };
  return { ok: true, design: await designView(await rowIn(projectId, id), actor) };
}
