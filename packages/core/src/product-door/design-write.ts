// The design door's two document writes, `design_create` and `design_revise`: each answers its act,
// the design's head and what the write changed (ISS-87 c4); view=full answers the whole workflow.

import type { DESIGN_VIEWS } from '@forge/contracts/workflows';
import { RefusalError } from '../lib/refusal.js';
import type { McpContext } from '../lib/tool.js';
import { need } from '../lib/tool-args.js';
import {
  createBodyOf,
  createWorkflow,
  ignoredByWrite,
  readBackOf,
  updateWorkflow,
  workflowWriteAnswerOf,
  writtenWorkflowView,
} from '../workflows/index.js';
import { settled } from './args.js';
import { actorOf } from './context.js';

type WriteInput = {
  projectId: string;
  workflowId?: string | undefined;
  body?: unknown;
  view?: (typeof DESIGN_VIEWS)[number] | undefined;
};

async function writtenWorkflow(
  act: 'create' | 'revise',
  outcome: Awaited<ReturnType<typeof createWorkflow>>,
  i: WriteInput,
) {
  const done = settled(outcome, 'WORKFLOW_REFUSED');
  const shown = await writtenWorkflowView(done.row, done.document);
  if (i.view === 'full') return { act, ...shown, created: done.created };
  return workflowWriteAnswerOf(shown, act, done);
}

export async function design_create(ctx: McpContext, i: WriteInput) {
  const { body } = need(i, 'design_create', 'body');
  const { baseRevision, document, ignored } = createBodyOf(body);
  const writer = actorOf(ctx);
  const outcome = await createWorkflow({
    projectId: i.projectId,
    writer,
    baseRevision,
    raw: document,
  });
  return {
    ...(await writtenWorkflow('create', outcome, i)),
    ...(ignored.length > 0 ? { ignored } : {}),
  };
}

export async function design_revise(ctx: McpContext, i: WriteInput) {
  const { workflowId, body } = need(i, 'design_revise', 'workflowId', 'body');
  const read = readBackOf(body, workflowId);
  if (!read.ok) throw new RefusalError(read.refusals, 'WORKFLOW_REFUSED');
  const outcome = await updateWorkflow({
    projectId: i.projectId,
    id: workflowId,
    writer: actorOf(ctx),
    baseRevision: read.baseRevision,
    raw: read.document,
    issue: read.issue,
    why: read.why,
  });
  return {
    ...(await writtenWorkflow('revise', outcome, i)),
    ignored: ignoredByWrite(read.ignored, outcome.ok ? outcome.issueUnused : undefined),
  };
}
