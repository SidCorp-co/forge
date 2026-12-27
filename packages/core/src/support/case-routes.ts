// The session's REST twins of forge_support's case acts (ISS-1536 phase 2): each runs the act its MCP
// action runs (`acts.ts`), and admits only the room's own session under its current turn's token.

import {
  supportCaseReadRequestSchema,
  supportCaseSayRequestSchema,
  supportCaseWaitRequestSchema,
} from '@forge/contracts/support-case';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { act, SESSION_ONLY } from './session-door.js';

export function mountCaseSessionRoutes(app: Hono<{ Variables: AuthVars }>): void {
  const projectParam = zValidator(
    'param',
    z.object({ id: z.uuid() }),
    invalid('invalid path: the project id is a uuid'),
  );
  app.post(
    '/:id/support/session/case-says',
    projectParam,
    SESSION_ONLY,
    strictBody(
      supportCaseSayRequestSchema,
      '{ case | title, body, waitOn?, options?, recommendation?, followUpAt?, resolve?, withdraw?, project? }',
    ),
    (c) => act(c, c.req.valid('param').id, { action: 'case_say', ...c.req.valid('json') }),
  );
  app.post(
    '/:id/support/session/case-reads',
    projectParam,
    SESSION_ONLY,
    strictBody(supportCaseReadRequestSchema, '{ case?, after?, project? }'),
    (c) => act(c, c.req.valid('param').id, { action: 'case_read', ...c.req.valid('json') }),
  );
  app.post(
    '/:id/support/session/case-waits',
    projectParam,
    SESSION_ONLY,
    strictBody(supportCaseWaitRequestSchema, '{ case, after, project? }'),
    (c) => act(c, c.req.valid('param').id, { action: 'case_wait', ...c.req.valid('json') }),
  );
}
