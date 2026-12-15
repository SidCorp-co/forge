// The doors a project's hands take a room agent's work order through (ISS-1785, REQ-128): list what it
// owes, claim an order (a replacement resumes one whose lease lapsed, with the request, the member's
// words and the last checkpoint), say where it stands (a checkpoint, which renews the lease) and hand
// back its result, which reaches the room agent as its next turn through the same hand-over
// `master-tells` makes. Under the project's own grants: `project.write`, which a pane's checkout
// credential or a pipeline run's holds. The order is filed by the room agent (`work-order-act.ts`).

import {
  supportWorkOrderCheckpointSchema,
  supportWorkOrderResultSchema,
} from '@forge/contracts/support-case';
import type { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/client.js';
import { recordActivityTx } from '../issues/index.js';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { tellRoomAgent } from './master-tell.js';
import { roomById } from './store.js';
import {
  checkpointWorkOrder,
  claimWorkOrder,
  heldRefusal,
  settleWorkOrder,
  workOrderOf,
  workOrdersOwed,
} from './work-order-store.js';

const orderParam = zValidator(
  'param',
  z.object({ id: z.uuid(), order: z.uuid() }),
  invalid('invalid path: the project id and the order id are uuids'),
);
const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);

const ridOf = async (roomId: string): Promise<string> => {
  const room = await roomById(roomId);
  if (!room) throw new Error(`support: work order room ${roomId} is gone`);
  return room.rid;
};

export function mountWorkOrderRoutes(app: Hono<{ Variables: AuthVars }>): void {
  app.get(
    '/:id/support/work-orders',
    projectParam,
    requiresOnParam('project.write', 'id'),
    noQuery,
    async (c) => c.json({ owed: await workOrdersOwed(c.req.valid('param').id) }),
  );

  app.post(
    '/:id/support/work-orders/:order/claim',
    orderParam,
    requiresOnParam('project.write', 'id'),
    strictBody(z.strictObject({}), '{}'),
    async (c) => {
      const { id, order } = c.req.valid('param');
      const out = await claimWorkOrder(id, order, c.get('userId'), ridOf);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );

  app.post(
    '/:id/support/work-orders/:order/checkpoint',
    orderParam,
    requiresOnParam('project.write', 'id'),
    strictBody(supportWorkOrderCheckpointSchema, '{ note }'),
    async (c) => {
      const { id, order } = c.req.valid('param');
      const out = await checkpointWorkOrder(id, order, c.get('userId'), c.req.valid('json').note);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );

  app.post(
    '/:id/support/work-orders/:order/result',
    orderParam,
    requiresOnParam('project.write', 'id'),
    strictBody(supportWorkOrderResultSchema, '{ status: done | failed | declined, facts }'),
    async (c) => {
      const { id, order: orderId } = c.req.valid('param');
      const userId = c.get('userId');
      const body = c.req.valid('json');
      const stop = await heldRefusal(id, orderId, userId);
      if (stop) return refused(c, stop.ok ? [] : stop.refusals, 'SUPPORT_REFUSED');
      const order = await workOrderOf(id, orderId);
      if (!order) throw new Error('support: a held work order vanished');
      const rid = await ridOf(order.roomId);
      // the result reaches the thread first: a hand-over that is refused leaves the order open and held
      const told = await tellRoomAgent(
        { userId, projectId: id },
        {
          thread: order.thread,
          rid,
          facts: `The work you ordered (order ${order.id}, for the member's message ${order.messageId}) ended ${body.status}. ${body.facts}`,
        },
      );
      if (!told.ok) return refused(c, told.refusals, 'SUPPORT_REFUSED');
      const settled = await settleWorkOrder(id, orderId, userId, body.status, body.facts);
      if (!settled.ok) return refused(c, settled.refusals, 'SUPPORT_REFUSED');
      if (order.issueId) {
        await recordActivityTx(db, {
          issueId: order.issueId,
          actor: { type: 'user', id: userId, agency: 'agent' },
          action: 'work_order_result',
          payload: { order: order.id, status: body.status, messageId: order.messageId },
        });
      }
      return c.json({ order: order.id, status: settled.value.status, tell: told.value });
    },
  );
}
