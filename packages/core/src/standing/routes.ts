import { Hono } from 'hono';
import { withPageReads } from '../db/observed-reads.js';
import { egressForRequest } from '../lib/data-egress.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { idParamSchema } from '../middleware/route-errors.js';
import { invalid, noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { pendingConditionsOf } from './pending-conditions.js';
import { openStandings } from './read.js';

export const standingRoutes = new Hono<{ Variables: AuthVars }>();
standingRoutes.use('/:id/standings', requireAuth(), assertEmailVerified());

/**
 * Every open item's standing, stuck first: the read every surface and the steward take (REQ-48 BC-8),
 * and beside it every decision still holding an open issue on a condition, with its age (ISS-1538),
 * and each platform reading as last observed, with when (ISS-2304).
 */
standingRoutes.get(
  '/:id/standings',
  zValidator('param', idParamSchema, invalid('invalid path: /api/projects/<project>/standings')),
  requiresOnParam('project.read', 'id'),
  noQuery,
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    const agency = c.get('agency');
    if (!agency) throw new Error('standings: a request reached its handler without an auth gate');
    const { value, observed } = await withPageReads(async () => {
      const standings = await openStandings(projectId);
      return { standings, pendingConditions: await pendingConditionsOf(standings) };
    });
    return c.json(
      await egressForRequest(
        agency,
        projectId,
        'issue',
        { ...value, observed },
        'the project standings',
      ),
    );
  },
);
