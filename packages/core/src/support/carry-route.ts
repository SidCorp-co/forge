// The route of the carry door (`carry-files.ts`): a master hands core a member's message and the item
// filed from it, and core stores the message's files on the item (ISS-1885).

import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { carryMessageFiles } from './carry-files.js';

const CHAT_ID = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/);

/** `POST /:id/support/master-carries`: every file of a member's message onto the feedback or issue filed from it. */
export function mountCarryRoute(routes: Hono<{ Variables: AuthVars }>): void {
  routes.post(
    '/:id/support/master-carries',
    zValidator('param', z.object({ id: z.uuid() }), invalid('invalid path: a project uuid')),
    requiresOnParam('project.write', 'id'),
    strictBody(
      z.strictObject({
        rid: CHAT_ID,
        message: CHAT_ID,
        attachTo: z.string().trim().min(1).max(64),
      }),
      '{ rid: the room, message: the member message carrying the files, attachTo: FB-n | ISS-n }',
    ),
    async (c) => {
      const out = await carryMessageFiles(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
}
