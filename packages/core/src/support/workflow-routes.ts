// The session's REST twins of forge_support's workflow acts (ISS-1545): each runs the act its MCP action
// runs (`acts.ts`), and admits only the room's own session under its current turn's token.

import {
  supportWorkflowEditRequestSchema,
  supportWorkflowRequestSchema,
} from '@forge/contracts/support-workflow';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { act, SESSION_ONLY } from './session-door.js';

export function mountWorkflowSessionRoutes(app: Hono<{ Variables: AuthVars }>): void {
  const projectParam = zValidator(
    'param',
    z.object({ id: z.uuid() }),
    invalid('invalid path: the project id is a uuid'),
  );
  app.post(
    '/:id/support/session/workflows',
    projectParam,
    SESSION_ONLY,
    strictBody(supportWorkflowRequestSchema, '{ flow?, project? }'),
    (c) => act(c, c.req.valid('param').id, { action: 'workflow', ...c.req.valid('json') }),
  );
  app.post(
    '/:id/support/session/workflow-edits',
    projectParam,
    SESSION_ONLY,
    strictBody(
      supportWorkflowEditRequestSchema,
      '{ thread, flow, baseRevision, document, why, issue?, project? }',
    ),
    (c) => act(c, c.req.valid('param').id, { action: 'workflow_edit', ...c.req.valid('json') }),
  );
}
