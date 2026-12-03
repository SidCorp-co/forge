// The acts a room agent makes about what it has said and learned (ISS-1256, ISS-1485, ISS-1535): the
// term a person names, the case it keeps, an edit of its own earlier post and the workflow designs it
// reads and edits. One dispatcher, so
// `acts.ts:act` stays inside its line cap and these read the same way.

import { type KeepActInput, keepAct } from './keep-act.js';
import type { OpsOutcome } from './ops-types.js';
import { type EditActInput, editReply } from './reply-edit.js';
import type { RoomRow } from './store.js';
import { type TermActInput, termAct } from './term-act.js';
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
  | WorkflowEditActInput;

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
  }
}
