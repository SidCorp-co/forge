// The doors a master keeps its room ledger with, posting nothing (ISS-2288): promise moves, settles and reopens.

import {
  masterLedgerThreadSchema,
  supportMasterPromiseMoveRequestSchema,
  supportMasterSettleReopenRequestSchema,
  supportMasterSettleRequestSchema,
} from '@forge/contracts/support-channel';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { movePromise } from './master-promise.js';
import { openPromisesOf, promiseRecordOf } from './master-promise-read.js';
import {
  owedListOf,
  reopenSettle,
  settleOwed,
  settlesOfThreadNewestFirst,
} from './master-settle.js';

const CHAT_ID = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/);

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);

export function mountMasterLedgerRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  routes.post(
    '/:id/support/master-promises/:promise',
    zValidator(
      'param',
      z.object({ id: z.uuid(), promise: z.uuid() }),
      invalid('invalid path: /:id/support/master-promises/:promise, both uuids'),
    ),
    requiresOnParam('project.write', 'id'),
    strictBody(supportMasterPromiseMoveRequestSchema, '{ to?, waitsOn?, reason }'),
    async (c) => {
      const { id, promise } = c.req.valid('param');
      const out = await movePromise(
        { userId: c.get('userId'), projectId: id },
        promise,
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
  // one promise wherever it went and however it closed, for any project it was charged to (ISS-2288 c26)
  routes.get(
    '/:id/support/master-promises/:promise',
    zValidator(
      'param',
      z.object({ id: z.uuid(), promise: z.uuid() }),
      invalid('invalid path: /:id/support/master-promises/:promise, both uuids'),
    ),
    requiresOnParam('project.read', 'id'),
    noQuery,
    async (c) => {
      const { id, promise } = c.req.valid('param');
      const out = await promiseRecordOf(id, promise);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
  routes.get(
    '/:id/support/master-promises',
    projectParam,
    requiresOnParam('project.read', 'id'),
    noQuery,
    async (c) => c.json({ promises: await openPromisesOf(c.req.valid('param').id) }),
  );
  routes.post(
    '/:id/support/master-settles',
    projectParam,
    requiresOnParam('project.write', 'id'),
    strictBody(supportMasterSettleRequestSchema, '{ rid, thread, messages, answer, reason }'),
    async (c) => {
      const out = await settleOwed(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value, 201);
    },
  );
  // every message owed to the project's master, oldest first: the pass line names only the newest (ISS-2193 c1)
  routes.get(
    '/:id/support/master-owed',
    projectParam,
    requiresOnParam('project.write', 'id'),
    zValidator(
      'query',
      z.strictObject({ rid: CHAT_ID.optional(), thread: masterLedgerThreadSchema.optional() }),
      invalid(
        "invalid query: { rid?: the room, thread?: the chat message id that opens the thread, or a check notice's check:<name>:<firing> as the list names it }",
      ),
    ),
    async (c) => {
      const { rid, thread } = c.req.valid('query');
      return c.json({ owed: await owedListOf(c.req.valid('param').id, { rid, thread }) });
    },
  );
  routes.get(
    '/:id/support/master-settles',
    projectParam,
    requiresOnParam('project.read', 'id'),
    zValidator(
      'query',
      z.strictObject({ rid: CHAT_ID, thread: masterLedgerThreadSchema }),
      invalid(
        "invalid query: { rid: the room, thread: the chat message id that opens the thread, or a check notice's check:<name>:<firing> }",
      ),
    ),
    async (c) => {
      const { rid, thread } = c.req.valid('query');
      return c.json({
        settles: await settlesOfThreadNewestFirst(c.req.valid('param').id, rid, thread),
      });
    },
  );
  routes.post(
    '/:id/support/master-settles/:settle/reopen',
    zValidator(
      'param',
      z.object({ id: z.uuid(), settle: z.uuid() }),
      invalid('invalid path: /:id/support/master-settles/:settle/reopen, both uuids'),
    ),
    requiresOnParam('project.write', 'id'),
    strictBody(supportMasterSettleReopenRequestSchema, '{ reason }'),
    async (c) => {
      const { id, settle } = c.req.valid('param');
      const out = await reopenSettle(
        { userId: c.get('userId'), projectId: id },
        settle,
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
}
