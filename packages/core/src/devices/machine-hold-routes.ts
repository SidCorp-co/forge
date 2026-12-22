// The machine-hold doors (REQ-137 BC-8, ISS-1995). Place and release need `project.write` on the
// holding project (a project master or an admin, the existing grant rules); reading needs
// `project.read` and lists the live holds on the boxes the project runs on.

import { REASON_LINE_MAX } from '@forge/contracts/comments';
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { db } from '../db/client.js';
import { runners } from '../db/schema.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { badRequest, idParamSchema } from '../middleware/route-errors.js';
import { noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { assertDeviceBoundToProject } from './device-project.js';
import {
  holdIsLive,
  MachineHoldHeld,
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

function held(e: unknown): never {
  if (e instanceof MachineHoldHeld) {
    throw new HTTPException(409, {
      message: e.message,
      cause: { code: 'MACHINE_HOLD_HELD', details: e.hold },
    });
  }
  throw e;
}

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
    const boxes = await db
      .selectDistinct({ deviceId: runners.deviceId })
      .from(runners)
      .where(and(eq(runners.projectId, id), eq(runners.type, 'claude-code')));
    const ids = boxes.flatMap((b) => (b.deviceId ? [b.deviceId] : []));
    return c.json({ holds: await readProjectMachineHolds(ids) });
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
      throw badRequest({ until: 'must be a time still ahead; an end time that has passed is no hold' });
    }
    await assertDeviceBoundToProject(body.deviceId, id);
    try {
      const hold = await placeMachineHold({
        deviceId: body.deviceId,
        projectId: id,
        reason: body.reason,
        until: new Date(body.until),
      });
      return c.json({ hold });
    } catch (e) {
      return held(e);
    }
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
    try {
      return c.json({ released: await releaseMachineHold(deviceId, id) });
    } catch (e) {
      return held(e);
    }
  },
);
