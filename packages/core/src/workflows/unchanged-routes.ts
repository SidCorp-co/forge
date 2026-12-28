// `POST /api/projects/:id/workflows/:workflow/unchanged` (ISS-2289 c90): a landed issue that changed
// none of the design's steps is recorded with its reason, behind the auth every workflow path carries.

import { REASON_LINE_MAX } from '@forge/contracts/comments';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { recordUnchangedAs } from './design-unchanged.js';
import { answerDesign, writeView } from './design-write-answer.js';
import { WRITE } from './route-declarations.js';
import { flowResolved } from './workflow-ref.js';

export const unchangedRoutes = new Hono<{ Variables: AuthVars }>();

unchangedRoutes.post(
  '/:id/workflows/:workflow/unchanged',
  zValidator(
    'param',
    z.object({ id: z.uuid(), workflow: z.string().trim().min(1).max(200) }),
    invalid('invalid path: a project uuid and a workflow uuid or flow'),
  ),
  flowResolved(),
  writeView,
  WRITE,
  strictBody(
    z.strictObject({
      issue: z.string().trim().min(1).max(200),
      reason: z.string().trim().min(1).max(REASON_LINE_MAX),
    }),
    '{ issue, reason } names the landed issue, by uuid or key, that changed none of this design’s steps, and why; reason is not empty',
  ),
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    const body = c.req.valid('json');
    const agency = c.get('agency');
    if (!agency) throw new Error('workflows: a write reached its handler without an auth gate');
    return answerDesign(
      c,
      await recordUnchangedAs({
        projectId: id,
        id: workflow,
        actor: { userId: c.get('userId'), agency },
        issue: body.issue,
        reason: body.reason,
      }),
      'record_unchanged',
      c.req.valid('query').view,
    );
  },
);
