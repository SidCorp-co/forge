// The REST door of the typed data reads (ISS-1847, REQ-126 BC-10), registered onto the server
// catalogue's router beside its other doors.

import {
  SERVER_DATA_READ_SHAPE,
  type ServerDataReadResponse,
  serverDataReadRequestSchema,
} from '@forge/contracts/server-data-reads';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, restActor } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { readServerData } from './data-reads.js';

export function registerDataReadRoutes(projectServerRoutes: Hono<{ Variables: AuthVars }>): void {
  projectServerRoutes.post(
    '/:id/servers/data-reads',
    zValidator(
      'param',
      z.object({ id: z.uuid() }),
      invalid('invalid path: /api/projects/<project uuid>/servers/data-reads'),
    ),
    requiresOnParam('servers.command', 'id'),
    strictBody(serverDataReadRequestSchema, SERVER_DATA_READ_SHAPE),
    async (c) => {
      const out = await readServerData(c.req.valid('param').id, restActor(c), c.req.valid('json'));
      if (!out.ok) return refused(c, out.refusals, 'SERVER_REFUSED');
      return c.json({ data: out.data } satisfies ServerDataReadResponse);
    },
  );
}
