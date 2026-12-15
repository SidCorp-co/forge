// The acts a room agent makes about what it has said and learned (ISS-1256, ISS-1485, ISS-1535): the
// term a person names, the case it keeps, an edit of its own earlier post, the workflow designs it
// reads and edits, and what it says, reads and waits for in a case (ISS-1536). One dispatcher, so
// `acts.ts:act` stays inside its line cap and these read the same way.

import { type CaseActInput, caseAct } from './case-act.js';
import { type KeepActInput, keepAct } from './keep-act.js';
import { type MasterAskActInput, masterAskAct } from './master-ask-act.js';
import type { OpsOutcome } from './ops-types.js';
import { type EditActInput, editReply } from './reply-edit.js';
import type { RoomRow } from './store.js';
import { type TermActInput, termAct } from './term-act.js';
import { type WorkOrderActInput, workOrderAct } from './work-order-act.js';
import {
  type WorkflowActInput,
  type WorkflowEditActInput,
  workflowAct,
  workflowEditAct,
} from './workflow-act.js';

export type OwnActInput =
  | TermActInput
  | KeepActInput
  | EditActInput
  | WorkflowActInput
  | WorkflowEditActInput
  | CaseActInput
  | MasterAskActInput
  | WorkOrderActInput;

const OWN_ACTS: readonly string[] = [
  'term',
  'keep',
  'edit',
  'workflow',
  'workflow_edit',
  'case_say',
  'case_read',
  'case_wait',
  'master_ask',
  'work_order',
];

/** Whether an act is one of these, so `acts.ts:act` routes them in one line. */
export const isOwnAct = (input: { action: string }): input is OwnActInput =>
  OWN_ACTS.includes(input.action);

export async function ownAct(room: RoomRow, input: OwnActInput): Promise<OpsOutcome<unknown>> {
  switch (input.action) {
    case 'term':
      return termAct(room, input);
    case 'keep':
      return keepAct(room, input);
    case 'edit':
      return editReply(room, input);
    case 'workflow':
      return workflowAct(room, input);
    case 'workflow_edit':
      return workflowEditAct(room, input);
    case 'case_say':
    case 'case_read':
    case 'case_wait':
      return caseAct(room, input);
    case 'master_ask':
      return masterAskAct(room, input);
    case 'work_order':
      return workOrderAct(room, input);
  }
}
