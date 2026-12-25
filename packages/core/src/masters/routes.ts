import { MASTER_PASS_PAGE_DEFAULT, MASTER_PASS_PAGE_MAX } from '@forge/contracts/master-standing';
import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { readMasterOwedNow } from './owed-read.js';
import { listMasterPasses, readMasterStandingWithSlots } from './read.js';

const projectParam = z.object({ id: z.uuid() });
const noQuery = z.strictObject({});
const passQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MASTER_PASS_PAGE_MAX).default(MASTER_PASS_PAGE_DEFAULT),
  before: z.iso.datetime({ offset: true }).optional(),
  sessionId: z.uuid().optional(),
});

export const masterStandingRoutes = new Hono<{ Variables: AuthVars }>();
masterStandingRoutes.use('/:id/masters/standing', requireAuth(), assertEmailVerified());
masterStandingRoutes.use('/:id/masters/passes', requireAuth(), assertEmailVerified());
masterStandingRoutes.use('/:id/masters/owed', requireAuth(), assertEmailVerified());

masterStandingRoutes.get(
  '/:id/masters/standing',
  zValidator(
    'param',
    projectParam,
    invalid('invalid path: /api/projects/<project uuid>/masters/standing'),
  ),
  requiresOnParam('project.read', 'id'),
  zValidator('query', noQuery),
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    return c.json(await readMasterStandingWithSlots(projectId));
  },
);

masterStandingRoutes.get(
  '/:id/masters/passes',
  zValidator(
    'param',
    projectParam,
    invalid('invalid path: /api/projects/<project uuid>/masters/passes'),
  ),
  requiresOnParam('project.read', 'id'),
  zValidator('query', passQuery),
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    const q = c.req.valid('query');
    return c.json(
      await listMasterPasses(projectId, {
        limit: q.limit,
        before: q.before ?? null,
        sessionId: q.sessionId ?? null,
      }),
    );
  },
);

// the owed line the master would be shown now, composed as the box's verdict composes it and writing
// nothing (ISS-1421): a judge, which may write nothing, reads what a master owes here
masterStandingRoutes.get(
  '/:id/masters/owed',
  zValidator(
    'param',
    projectParam,
    invalid('invalid path: /api/projects/<project uuid>/masters/owed'),
  ),
  requiresOnParam('project.read', 'id'),
  zValidator('query', noQuery),
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    // the read is the heaviest the door has: it stops between its round trips once the caller has dropped (ISS-2207)
    const gone = c.req.raw.signal;
    try {
      return c.json(await readMasterOwedNow(projectId, gone));
    } catch (err) {
      if (gone.aborted) return new Response(null, { status: 499 });
      throw err;
    }
  },
);

export { deviceMasterRoutes } from './device-routes.js';
