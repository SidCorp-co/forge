// Place and release need project.write on the holder; reading needs project.read.

import { REASON_LINE_MAX } from '@forge/contracts/comments';
import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { badRequest, idParamSchema } from '../middleware/route-errors.js';
import { noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { assertDeviceBoundToProject } from './device-project.js';
import {
  holdIsLive,
  placeMachineHold,
  readProjectMachineHolds,
  releaseMachineHold,
} from './machine-hold.js';

const placeSchema = z.object({
  deviceId: z.uuid(),
  reason: z.string().trim().min(1).max(REASON_LINE_MAX),
  until: z.iso.datetime({ offset: true }),
});
const deviceParamSchema = z.object({ id: z.uuid(), deviceId: z.uuid() });

export const projectMachineHoldRoutes = new Hono<{ Variables: AuthVars }>();

projectMachineHoldRoutes.get(
  '/:id/machine-holds',
  requireAuth(),
  assertEmailVerified(),
  zValidator('param', idParamSchema),
  requiresOnParam('project.read', 'id'),
  noQuery,
  async (c) => {
    const { id } = c.req.valid('param');
    return c.json({ holds: await readProjectMachineHolds(id) });
  },
);

projectMachineHoldRoutes.put(
  '/:id/machine-holds',
  requireAuth(),
  assertEmailVerified(),
  zValidator('param', idParamSchema),
  requiresOnParam('project.write', 'id'),
  zValidator('json', placeSchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    if (!holdIsLive(new Date(body.until), new Date())) {
      throw badRequest({
        until: 'must be a time still ahead; an end time that has passed is no hold',
      });
    }
    await assertDeviceBoundToProject(body.deviceId, id);
    const hold = await placeMachineHold({
      deviceId: body.deviceId,
      projectId: id,
      reason: body.reason,
      until: new Date(body.until),
    });
    return c.json({ hold });
  },
);

projectMachineHoldRoutes.delete(
  '/:id/machine-holds/:deviceId',
  requireAuth(),
  assertEmailVerified(),
  zValidator('param', deviceParamSchema),
  requiresOnParam('project.write', 'id'),
  noQuery,
  async (c) => {
    const { id, deviceId } = c.req.valid('param');
    return c.json({ released: await releaseMachineHold(deviceId, id) });
  },
);
