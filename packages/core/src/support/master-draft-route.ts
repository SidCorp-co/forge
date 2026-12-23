// The master's two doors of the room-reply teaching (ISS-2045): the draft check it calls before a post, and
// the per-day measure of how many posts kept the shape. Both are facts, neither refuses anything.

import {
  SUPPORT_MASTER_DRAFT_CHECK_SHAPE,
  supportMasterDraftCheckRequestSchema,
} from '@forge/contracts/support-reply-audit';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { masterDraftCheck } from './master-draft-check.js';
import { replyShapeReport } from './reply-shape-days.js';

const param = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: a project uuid'),
);

export function mountMasterDraftRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  routes.post(
    '/:id/support/master-draft-checks',
    param,
    requiresOnParam('project.write', 'id'),
    strictBody(supportMasterDraftCheckRequestSchema, SUPPORT_MASTER_DRAFT_CHECK_SHAPE),
    async (c) => {
      const out = await masterDraftCheck(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
  routes.get(
    '/:id/support/reply-shape-days',
    param,
    requiresOnParam('project.read', 'id'),
    zValidator(
      'query',
      z.object({ days: z.coerce.number().int().min(1).max(60).default(14) }),
      invalid('invalid query: days is a whole number from 1 to 60'),
    ),
    async (c) => c.json(await replyShapeReport(c.req.valid('param').id, c.req.valid('query').days)),
  );
}
