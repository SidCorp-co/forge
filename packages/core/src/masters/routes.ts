import { MASTER_PASS_PAGE_DEFAULT, MASTER_PASS_PAGE_MAX } from '@forge/contracts/master-standing';
import {
  type RegisteredAgentsList,
  registeredAgentsQuerySchema,
} from '@forge/contracts/registered-agents';
import { Hono } from 'hono';
import { z } from 'zod';
import { withPageReads } from '../db/observed-reads.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { readMasterOwedNow } from './owed-read.js';
import { listMasterPasses, readMasterStandingWithSlots } from './read.js';
import { listRegisteredAgents } from './registered-agents.js';
import { readTokenDay } from './token-meter.js';

const projectParam = z.object({ id: z.uuid() });
const noQuery = z.strictObject({});
const passQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MASTER_PASS_PAGE_MAX).default(MASTER_PASS_PAGE_DEFAULT),
  before: z.iso.datetime({ offset: true }).optional(),
  sessionId: z.uuid().optional(),
});
const tokenDayQuery = z.strictObject({ day: z.iso.date().optional() });

export const masterStandingRoutes = new Hono<{ Variables: AuthVars }>();
masterStandingRoutes.use('/:id/masters/standing', requireAuth(), assertEmailVerified());
masterStandingRoutes.use('/:id/masters/passes', requireAuth(), assertEmailVerified());
masterStandingRoutes.use('/:id/masters/owed', requireAuth(), assertEmailVerified());
masterStandingRoutes.use('/:id/masters/token-meter', requireAuth(), assertEmailVerified());
masterStandingRoutes.use('/:id/registered-agents', requireAuth(), assertEmailVerified());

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
// nothing (ISS-1421): a judge reads what a master owes here, platforms as last observed (ISS-2304)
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
    const gone = c.req.raw.signal;
    try {
      const { value, observed } = await withPageReads(() => readMasterOwedNow(projectId, gone));
      return c.json({ ...value, observed });
    } catch (err) {
      if (gone.aborted) return new Response(null, { status: 499 });
      throw err;
    }
  },
);

masterStandingRoutes.get(
  '/:id/masters/token-meter',
  zValidator(
    'param',
    projectParam,
    invalid('invalid path: /api/projects/<project uuid>/masters/token-meter'),
  ),
  requiresOnParam('project.read', 'id'),
  zValidator('query', tokenDayQuery),
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    const day = c.req.valid('query').day ?? new Date().toISOString().slice(0, 10);
    return c.json(await readTokenDay(projectId, day));
  },
);

export { adoptedSessionRoutes } from './adopted-routes.js';
export { deviceMasterRoutes } from './device-routes.js';

// the agent sessions that are not Claude Code its boxes registered (ISS-2414), by name or all of the
// project's: who each is, whom it serves, its last turn and state, read by members and agents only
masterStandingRoutes.get(
  '/:id/registered-agents',
  zValidator(
    'param',
    projectParam,
    invalid('invalid path: /api/projects/<project uuid>/registered-agents'),
  ),
  requiresOnParam('project.read', 'id'),
  zValidator('query', registeredAgentsQuerySchema),
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    const { name } = c.req.valid('query');
    const agents = await listRegisteredAgents({ projectId, ...(name ? { name } : {}) });
    return c.json({ agents } satisfies RegisteredAgentsList);
  },
);
