// The capability check and its count over REST (ISS-1693), for a master and its runs. A read of what
// the project holds and a count of asks for it; neither blocks a post nor reads a value.

import {
  CAPABILITY_CHECK_SHAPE,
  capabilityCheckRequestSchema,
} from '@forge/contracts/capability-check';
import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnResolved } from '../permissions/index.js';
import { checkHoldings } from './check.js';
import { readHeldAsks } from './held-asks.js';

const projectParam = zValidator(
  'param',
  z.strictObject({ id: z.uuid() }),
  invalid('invalid path: /api/projects/<project id>/capabilities/…'),
);

/** Under `/api/projects`: POST `/:id/capabilities/check`, GET `/:id/capabilities/held-asks`. */
export const capabilityRoutes = new Hono<{ Variables: AuthVars }>();
capabilityRoutes.use('/:id/capabilities/*', requireAuth(), assertEmailVerified());

capabilityRoutes.post(
  '/:id/capabilities/check',
  projectParam,
  requiresOnResolved('project.read', 'the project the path names'),
  strictBody(capabilityCheckRequestSchema, CAPABILITY_CHECK_SHAPE),
  async (c) => {
    const { want, kind } = c.req.valid('json');
    return c.json({
      check: await checkHoldings({
        projectId: c.req.valid('param').id,
        want,
        ...(kind ? { kind } : {}),
        audience: 'master',
      }),
    });
  },
);

const heldAsksQuery = z.strictObject({
  days: z.coerce.number().int().min(1).max(90).default(14),
});

capabilityRoutes.get(
  '/:id/capabilities/held-asks',
  projectParam,
  requiresOnResolved('project.read', 'the project the path names'),
  zValidator('query', heldAsksQuery, invalid('invalid query: ?days=<1..90>, 14 when omitted')),
  async (c) =>
    c.json({
      days: await readHeldAsks(c.req.valid('param').id, c.req.valid('query').days),
    }),
);
