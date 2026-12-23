// The session's REST twins of forge_support's attach_file (ISS-1512) and file_text (ISS-1514) acts: each runs the act its MCP action
// runs (`acts.ts`), and admits only the room's own session under its current turn's token.

import {
  SUPPORT_ATTACH_FILE_SHAPE,
  SUPPORT_FILE_TEXT_SHAPE,
  supportAttachFileRequestSchema,
  supportFileTextRequestSchema,
} from '@forge/contracts/support-file';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { mountDataReadSessionRoutes } from './data-read-routes.js';
import { mountDraftSessionRoutes } from './draft-routes.js';
import { mountHoldsSessionRoutes } from './holds-routes.js';
import { act, SESSION_ONLY } from './session-door.js';
import { mountSheetSessionRoutes } from './sheet-routes.js';
import { mountTreeSessionRoutes } from './tree-routes.js';

export function mountFileSessionRoutes(app: Hono<{ Variables: AuthVars }>): void {
  // the other document a person hands a room: a Google Sheet's link, read (ISS-1575)
  mountSheetSessionRoutes(app);
  mountDataReadSessionRoutes(app);
  // and the check of a reply before it posts (ISS-1732)
  mountDraftSessionRoutes(app);
  // and the check of what Forge already holds, asked before a resource is said missing (ISS-1693)
  mountHoldsSessionRoutes(app);
  // and the room's tree: place a message, reserve an ask, record a decision (ISS-2041)
  mountTreeSessionRoutes(app);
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
  app.post(
    '/:id/support/session/file-texts',
    zValidator(
      'param',
      z.object({ id: z.uuid() }),
      invalid('invalid path: the project id is a uuid'),
    ),
    SESSION_ONLY,
    strictBody(supportFileTextRequestSchema, SUPPORT_FILE_TEXT_SHAPE),
    (c) => act(c, c.req.valid('param').id, { action: 'file_text', ...c.req.valid('json') }),
  );
}
