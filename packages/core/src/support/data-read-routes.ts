// The session's REST twin of forge_support's data_read act (ISS-1847): it runs the act its MCP action
// runs (`acts.ts`), and admits only the room's own session under its current turn's token.

import {
  SUPPORT_DATA_READ_SHAPE,
  supportDataReadRequestSchema,
} from '@forge/contracts/support-data-read';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { act, SESSION_ONLY } from './session-door.js';

export function mountDataReadSessionRoutes(app: Hono<{ Variables: AuthVars }>): void {
  app.post(
    '/:id/support/session/data-reads',
    zValidator(
      'param',
      z.object({ id: z.uuid() }),
      invalid('invalid path: the project id is a uuid'),
    ),
    SESSION_ONLY,
    strictBody(supportDataReadRequestSchema, SUPPORT_DATA_READ_SHAPE),
    (c) => act(c, c.req.valid('param').id, { action: 'data_read', ...c.req.valid('json') }),
  );
}
