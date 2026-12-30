// The box ask door's own shape refusals (ISS-2095 c31): a wrong `projectId` or `about` answers under
// its own code, naming the field, the value sent and the shape it takes, never a 500.

import { QUESTION_ABOUT_SHAPE_SENTENCE } from '@forge/contracts/questions';
import type { z } from 'zod';
import { refuseFieldShape } from '../middleware/zod-validator.js';

const PROJECT_ID_SHAPE =
  "It takes the project's id, a uuid; `forge-runner question ask --project <slug>` resolves a slug the box binds to that id. Nothing was asked.";

export function askShapes(r: { success: boolean; error?: z.core.$ZodError; data?: unknown }): void {
  if (r.success || !r.error) return;
  const { issues } = r.error;
  refuseFieldShape(issues, r.data, 'projectId', 'QUESTION_PROJECT_ID_SHAPE', PROJECT_ID_SHAPE);
  refuseFieldShape(issues, r.data, 'about', 'QUESTION_ABOUT_SHAPE', QUESTION_ABOUT_SHAPE_SENTENCE);
}
