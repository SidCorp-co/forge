// The session's REST twin of forge_support's edit act (ISS-1535): it runs the act its MCP action
// runs (`acts.ts`), and admits only the room's own session under its current turn's token.

import { SUPPORT_EDIT_SHAPE, supportEditRequestSchema } from '@forge/contracts/support-edit';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { act, SESSION_ONLY } from './session-door.js';

export function mountEditSessionRoutes(app: Hono<{ Variables: AuthVars }>): void {
  app.patch(
    '/:id/support/session/replies',
    zValidator(
      'param',
      z.object({ id: z.uuid() }),
      invalid('invalid path: the project id is a uuid'),
    ),
    SESSION_ONLY,
    strictBody(supportEditRequestSchema, SUPPORT_EDIT_SHAPE),
    (c) => act(c, c.req.valid('param').id, { action: 'edit', ...c.req.valid('json') }),
  );
}
