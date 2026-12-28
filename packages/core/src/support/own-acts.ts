// The acts a room agent makes about what it has said and learned (ISS-1256, ISS-1485, ISS-1535): the
// term a person names, the case it keeps, an edit of its own post, the workflow designs it reads and
// edits, a case (ISS-1536), a store track (ISS-2341). One dispatcher, so
// `acts.ts:act` stays inside its line cap and these read the same way.

import { type CaseActInput, caseAct } from './case-act.js';
import { type KeepActInput, keepAct } from './keep-act.js';
import type { OpsOutcome } from './ops-types.js';
import { type EditActInput, editReply } from './reply-edit.js';
import type { RoomRow } from './store.js';
import { type StoreTrackActInput, storeTrackAct } from './store-track-act.js';
import { type TermActInput, termAct } from './term-act.js';
import { type TreeActInput, treeAct } from './tree-act.js';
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
  | TreeActInput
  | StoreTrackActInput;

const OWN_ACTS: readonly string[] = [
  'term',
  'keep',
  'edit',
  'workflow',
  'workflow_edit',
  'case_say',
  'case_read',
  'case_wait',
  'tree',
  'store_track',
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
    case 'tree':
      return treeAct(room, input);
    case 'store_track':
      return storeTrackAct(room, input);
  }
}
