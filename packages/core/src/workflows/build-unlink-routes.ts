// `DELETE /api/projects/:id/workflows/:workflow/builds` (ISS-2335): a build link made by mistake is
// removed with its reason, behind the auth the workflow routes put on every workflow path.

import { REASON_LINE_MAX } from '@forge/contracts/comments';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { unlinkBuildAs } from './build-unlink.js';
import { answerDesign, writeView } from './design-write-answer.js';
import { WRITE } from './route-declarations.js';
import { flowResolved } from './workflow-ref.js';

export const buildUnlinkRoutes = new Hono<{ Variables: AuthVars }>();

buildUnlinkRoutes.delete(
  '/:id/workflows/:workflow/builds',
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
    '{ issue, reason } names the issue whose build link to this workflow was a mistake, by uuid or key, and why the link is removed',
  ),
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    const body = c.req.valid('json');
    const agency = c.get('agency');
    if (!agency) throw new Error('workflows: a write reached its handler without an auth gate');
    return answerDesign(
      c,
      await unlinkBuildAs({
        projectId: id,
        id: workflow,
        actor: { userId: c.get('userId'), agency },
        issue: body.issue,
        reason: body.reason,
      }),
      'unlink_build',
      c.req.valid('query').view,
    );
  },
);
