// The session's REST twin of forge_support's draft_check act (ISS-1732): it runs the act its MCP action
// runs (`acts.ts`), and admits only the room's own session under its current turn's token.

import {
  SUPPORT_DRAFT_CHECK_SHAPE,
  supportDraftCheckRequestSchema,
} from '@forge/contracts/support-reply-audit';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { act, SESSION_ONLY } from './session-door.js';

export function mountDraftSessionRoutes(app: Hono<{ Variables: AuthVars }>): void {
  app.post(
    '/:id/support/session/draft-checks',
    zValidator(
      'param',
      z.object({ id: z.uuid() }),
      invalid('invalid path: the project id is a uuid'),
    ),
    SESSION_ONLY,
    strictBody(supportDraftCheckRequestSchema, SUPPORT_DRAFT_CHECK_SHAPE),
    (c) => act(c, c.req.valid('param').id, { action: 'draft_check', ...c.req.valid('json') }),
  );
}
