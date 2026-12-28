// The acts a room agent makes on its own project's records (ISS-1516, ISS-1256, ISS-1485, ISS-1545): the
// read of its work's state and the acts that keep it moving, the term it writes, the case it keeps, and
// the workflow designs it reads and edits. One door for the dispatch in `acts.ts`, which holds a line cap.

import { type KeepActInput, keepAct } from './keep-act.js';
import { type KeepMovingActInput, keepMoving } from './keep-moving.js';
import type { RoomRow } from './store.js';
import { systemRead } from './system-read.js';
import { type TermActInput, termAct } from './term-act.js';
import {
  type WorkflowActInput,
  type WorkflowEditActInput,
  workflowAct,
  workflowEditAct,
} from './workflow-act.js';

export type SystemActInput = {
  action: 'system';
  project?: string | undefined;
  app?: string | undefined;
  version?: string | undefined;
};

export type ProjectActInput =
  | SystemActInput
  | KeepMovingActInput
  | TermActInput
  | KeepActInput
  | WorkflowActInput
  | WorkflowEditActInput;

export function liveWorkAct(room: RoomRow, input: ProjectActInput) {
  switch (input.action) {
    case 'system':
      return systemRead(room, { project: input.project, app: input.app, version: input.version });
    case 'term':
      return termAct(room, input);
    case 'keep':
      return keepAct(room, input);
    case 'workflow':
      return workflowAct(room, input);
    case 'workflow_edit':
      return workflowEditAct(room, input);
    case 'keep_moving': {
      const { action: _, ...request } = input;
      return keepMoving(room, request);
    }
  }
}
