// `POST /api/projects/:id/support/room-setups`, the REST twin of `rooms.setup` (ISS-2327).

import { ROOM_SETUP_SHAPE, roomSetupRequestSchema } from '@forge/contracts/support-channel';
import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresByRule } from '../permissions/index.js';
import { setUpRoom } from './room-setup.js';

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);

const SETS_UP = requiresByRule(
  'permissions/master-acts.ts:requireMasterAct',
  "project.admin, which outside strict the project's master holds too (ISS-2327)",
  { permission: 'project.read', param: 'id' },
);

export const roomSetupRoutes = new Hono<{ Variables: AuthVars }>();

roomSetupRoutes.use('/:id/support/room-setups', requireAuth(), assertEmailVerified());

roomSetupRoutes.post(
  '/:id/support/room-setups',
  projectParam,
  SETS_UP,
  strictBody(roomSetupRequestSchema, ROOM_SETUP_SHAPE),
  async (c) =>
    c.json(
      await setUpRoom(
        { userId: c.get('userId'), agency: c.get('agency') === 'agent' ? 'agent' : 'human' },
        c.req.valid('param').id,
        c.req.valid('json'),
      ),
      201,
    ),
);
