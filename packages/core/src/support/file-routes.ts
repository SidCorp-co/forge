// The session's REST twins of forge_support's file acts, each admitting only the room's own session under its turn's token.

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
import { mountCollectRoutes } from './collect-route.js';
import { mountDataReadSessionRoutes } from './data-read-routes.js';
import { mountDraftSessionRoutes } from './draft-routes.js';
import { mountHoldsSessionRoutes } from './holds-routes.js';
import { act, SESSION_ONLY } from './session-door.js';
import { mountSheetSessionRoutes } from './sheet-routes.js';
import { mountTreeSessionRoutes } from './tree-routes.js';

export function mountFileSessionRoutes(app: Hono<{ Variables: AuthVars }>): void {
  mountSheetSessionRoutes(app);
  mountDataReadSessionRoutes(app);
  mountDraftSessionRoutes(app);
  mountHoldsSessionRoutes(app);
  mountTreeSessionRoutes(app);
  mountCollectRoutes(app);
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
