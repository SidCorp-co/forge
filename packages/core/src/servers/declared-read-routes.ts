// The REST door of a project's declared app-level reads (REQ-152): the list, and a run by name.
// Registered before the machine routes, so a read's name is never read as a machine's.

import {
  SERVER_DECLARED_READ_NAME,
  SERVER_DECLARED_READ_RUN_SHAPE,
  serverDeclaredReadRunSchema,
} from '@forge/contracts/servers';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, restActor } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { listDeclaredReads, runServiceRead } from './declared-reads.js';

export function registerDeclaredReadRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  routes.get(
    '/:id/servers/reads',
    zValidator(
      'param',
      z.object({ id: z.uuid() }),
      invalid('invalid path: /api/projects/<project uuid>/servers/reads'),
    ),
    requiresOnParam('servers.read', 'id'),
    noQuery,
    async (c) => c.json(await listDeclaredReads(c.req.valid('param').id)),
  );
  routes.post(
    '/:id/servers/reads/:name',
    zValidator(
      'param',
      z.object({ id: z.uuid(), name: z.string().regex(SERVER_DECLARED_READ_NAME) }),
      invalid(
        'invalid path: /api/projects/<project uuid>/servers/reads/<a declared read name: lower-case letters, digits and dashes>',
      ),
    ),
    requiresOnParam('servers.command', 'id'),
    noQuery,
    strictBody(serverDeclaredReadRunSchema, SERVER_DECLARED_READ_RUN_SHAPE),
    async (c) => {
      const { id, name } = c.req.valid('param');
      const out = await runServiceRead(id, restActor(c), name);
      return out.ok ? c.json(out.answer) : refused(c, out.refusals, 'SERVER_REFUSED');
    },
  );
}
