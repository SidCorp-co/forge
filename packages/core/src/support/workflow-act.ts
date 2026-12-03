// A room agent reads and edits its project's workflow designs (ISS-1545, REQ-116 BC-1 to BC-3), under its
// own account, through the design's own service (`workflows/agent-door.ts`): `workflow` reads the designs
// or one with the log of its revisions, `workflow_edit` writes a change to one with why. Nothing is
// stored here: an edit is a revision of the design and the log is a read over its revisions.

import type {
  SupportWorkflowEditRequest,
  SupportWorkflowRequest,
} from '@forge/contracts/support-workflow';
import { editDesignForAgent, listDesignsForAgent, readDesignForAgent } from '../workflows/index.js';
import { namedProject } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { refusalsOf } from './ops-writes.js';
import { knownThread, no } from './outcome.js';
import { asRoomAgent } from './reference-acts.js';
import type { RoomRow } from './store.js';

export type WorkflowActInput = { action: 'workflow' } & SupportWorkflowRequest;
export type WorkflowEditActInput = { action: 'workflow_edit' } & SupportWorkflowEditRequest;

const unknownFlow = (flow: string) =>
  no(
    'SUPPORT_REFUSED',
    '/flow',
    `the project draws no workflow ${flow}: read the list with workflow {} and name one of its flows`,
  );

/** `workflow`: the project's designs, or one by its flow with its document and the log of its revisions. */
export async function workflowAct(
  room: RoomRow,
  input: WorkflowActInput,
): Promise<OpsOutcome<unknown>> {
  const project = await namedProject(room, input.project);
  if (!project.ok) return project;
  const { id, slug } = project.value;
  return refusalsOf(() =>
    asRoomAgent(room, id, async () => {
      const actor = { userId: room.principalUserId, agency: 'agent' as const };
      if (!input.flow) {
        return {
          ok: true as const,
          value: { project: slug, designs: await listDesignsForAgent(actor, id) },
        };
      }
      const design = await readDesignForAgent(actor, id, input.flow);
      return design
        ? { ok: true as const, value: { project: slug, ...design } }
        : unknownFlow(input.flow);
    }),
  );
}

/** `workflow_edit`: a change to one design, kept in its log with who wrote it, when and why. */
export async function workflowEditAct(
  room: RoomRow,
  input: WorkflowEditActInput,
): Promise<OpsOutcome<unknown>> {
  const project = await namedProject(room, input.project);
  if (!project.ok) return project;
  if (!(await knownThread(room, input.thread))) {
    return no(
      'SUPPORT_THREAD_UNKNOWN',
      '/thread',
      `no member has written in thread ${input.thread} of this group: a change to a design names the case it comes from`,
    );
  }
  const { id, slug } = project.value;
  return refusalsOf(() =>
    asRoomAgent(room, id, async () => {
      const edited = await editDesignForAgent({
        actor: { userId: room.principalUserId, agency: 'agent' },
        projectId: id,
        flow: input.flow,
        baseRevision: input.baseRevision,
        document: input.document,
        why: input.why,
        issue: input.issue,
      });
      return edited
        ? { ok: true as const, value: { project: slug, ...edited } }
        : unknownFlow(input.flow);
    }),
  );
}
