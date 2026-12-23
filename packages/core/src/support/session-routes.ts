// The session's twins of `forge_support`'s acts, which admit only the room's own session, and the
// master's doors into the rooms it serves: the facts it hands a room's bot and the open threads of its
// rooms, under its project's own grants. A room agent's ask of a master is a case (`case-routes.ts`).

import {
  supportAskerRequestSchema,
  supportGuideRequestSchema,
} from '@forge/contracts/support-channel';
import { supportMasterTellRequestSchema } from '@forge/contracts/support-master-tell';
import {
  SUPPORT_KEEP_MOVING_SHAPE,
  SUPPORT_SYSTEM_SHAPE,
  supportKeepMovingRequestSchema,
  supportSystemRequestSchema,
} from '@forge/contracts/support-system';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { agentThreadsOf } from './agent-threads.js';
import { mountCaseSessionRoutes } from './case-routes.js';
import { tellRoomAgent } from './master-tell.js';
import { mountOwnerAskRoutes } from './owner-ask-routes.js';
import { mountRemovedDoors } from './removed-doors.js';
import { mountRoomIncidentRoutes } from './room-incident-routes.js';
import { act, SESSION_ONLY } from './session-door.js';
import { mountMasterTellOutcomeRoute } from './tell-outcome.js';
import { mountWorkflowSessionRoutes } from './workflow-routes.js';

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);

export function mountSessionRoutes(app: Hono<{ Variables: AuthVars }>): void {
  // who wrote a member's message and the thread around it (ISS-1250), read on the agent's call
  app.post(
    '/:id/support/session/askers',
    projectParam,
    SESSION_ONLY,
    strictBody(supportAskerRequestSchema, '{ thread, message }'),
    (c) => act(c, c.req.valid('param').id, { action: 'asker', ...c.req.valid('json') }),
  );
  // the room agent's guide, as the project or its org keeps it, else Forge's (ISS-1251)
  app.post(
    '/:id/support/session/guide',
    projectParam,
    SESSION_ONLY,
    strictBody(supportGuideRequestSchema, '{}'),
    (c) => act(c, c.req.valid('param').id, { action: 'guide' }),
  );
  // the live state of the project's work, read fresh, and the acts that keep it moving (ISS-1516)
  app.post(
    '/:id/support/session/systems',
    projectParam,
    SESSION_ONLY,
    strictBody(supportSystemRequestSchema, SUPPORT_SYSTEM_SHAPE),
    (c) => act(c, c.req.valid('param').id, { action: 'system', ...c.req.valid('json') }),
  );
  app.post(
    '/:id/support/session/keep-moving',
    projectParam,
    SESSION_ONLY,
    strictBody(supportKeepMovingRequestSchema, SUPPORT_KEEP_MOVING_SHAPE),
    (c) => act(c, c.req.valid('param').id, { action: 'keep_moving', ...c.req.valid('json') }),
  );

  mountWorkflowSessionRoutes(app);
  mountCaseSessionRoutes(app);
  mountOwnerAskRoutes(app);
  mountRoomIncidentRoutes(app);
  mountRemovedDoors(app);

  // a master hands a room's bot facts for a thread; the bot tells the room itself (ISS-1466)
  app.post(
    '/:id/support/master-tells',
    projectParam,
    requiresOnParam('project.write', 'id'),
    strictBody(supportMasterTellRequestSchema, '{ thread | ask, facts, rid?, attachments? }'),
    async (c) => {
      const out = await tellRoomAgent(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );

  // what became of a hand-over: queued, woken, posted, stayed silent or failed (ISS-1585)
  mountMasterTellOutcomeRoute(app);

  // the open threads of this project's rooms, with the promises, items and asks open in each
  app.get(
    '/:id/support/agent-threads',
    projectParam,
    requiresOnParam('project.read', 'id'),
    noQuery,
    async (c) => c.json(await agentThreadsOf(c.req.valid('param').id)),
  );
}
