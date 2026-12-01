// The session's REST twin of forge_support's attach_file act (ISS-1512): it runs the act its MCP action
// runs (`acts.ts`), and admits only the room's own session under its current turn's token.

import {
  SUPPORT_ATTACH_FILE_SHAPE,
  supportAttachFileRequestSchema,
} from '@forge/contracts/support-file';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { act, SESSION_ONLY } from './session-door.js';

export function mountFileSessionRoutes(app: Hono<{ Variables: AuthVars }>): void {
  app.post(
    '/:id/support/session/file-attachments',
    zValidator(
      'param',
      z.object({ id: z.uuid() }),
      invalid('invalid path: the project id is a uuid'),
    ),
    SESSION_ONLY,
    strictBody(supportAttachFileRequestSchema, SUPPORT_ATTACH_FILE_SHAPE),
    (c) => act(c, c.req.valid('param').id, { action: 'attach_file', ...c.req.valid('json') }),
  );
}
