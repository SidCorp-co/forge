// The REST doors of recorded shell sessions and of the Coolify pass-through (ISS-1847, REQ-126
// BC-15, BC-8), registered onto the server catalogue's router beside its other doors.

import {
  SERVER_COOLIFY_CALL_SHAPE,
  SERVER_SESSION_APPEND_SHAPE,
  SERVER_SESSION_LINE_LIST_SHAPE,
  SERVER_SESSION_LINE_ORDER_SHAPE,
  SERVER_SESSION_LINE_REPORT_SHAPE,
  SERVER_SESSION_LIST_SHAPE,
  SERVER_SESSION_OPEN_SHAPE,
  serverCoolifyCallSchema,
  serverSessionAppendSchema,
  serverSessionLineListQuerySchema,
  serverSessionLineOrderSchema,
  serverSessionLineReportSchema,
  serverSessionListQuerySchema,
  serverSessionOpenSchema,
} from '@forge/contracts/servers';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, restActor } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { callCoolify } from './coolify-door.js';
import { claimLine, linesOfProject, orderLine, reportLine } from './session-lines.js';
import {
  appendEntries,
  closeSession,
  openSession,
  sessionDetail,
  sessionsOfProject,
} from './sessions.js';

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: /api/projects/<project uuid>/servers'),
);
const serverParam = zValidator(
  'param',
  z.object({ id: z.uuid(), server: z.string().trim().min(1).max(200) }),
  invalid('invalid path: /api/projects/<project uuid>/servers/<server name>'),
);

export function registerSessionRoutes(projectServerRoutes: Hono<{ Variables: AuthVars }>): void {
  // ---- Recorded shell sessions: commands and output, scrubbed before they are stored ----

  const sessionParam = zValidator(
    'param',
    z.object({ id: z.uuid(), session: z.uuid() }),
    invalid('invalid path: /api/projects/<project uuid>/servers/sessions/<session uuid>'),
  );

  projectServerRoutes.get(
    '/:id/servers/sessions',
    projectParam,
    requiresOnParam('servers.read', 'id'),
    zValidator('query', serverSessionListQuerySchema, invalid(SERVER_SESSION_LIST_SHAPE)),
    async (c) =>
      c.json({ sessions: await sessionsOfProject(c.req.valid('param').id, c.req.valid('query')) }),
  );

  projectServerRoutes.post(
    '/:id/servers/sessions',
    projectParam,
    requiresOnParam('servers.command', 'id'),
    strictBody(serverSessionOpenSchema, SERVER_SESSION_OPEN_SHAPE),
    async (c) => {
      const out = await openSession(
        c.req.valid('param').id,
        restActor(c),
        c.req.valid('json').grantId,
      );
      return out.ok ? c.json(out, 201) : refused(c, out.refusals, 'SERVER_REFUSED');
    },
  );

  projectServerRoutes.get(
    '/:id/servers/sessions/:session',
    sessionParam,
    requiresOnParam('servers.read', 'id'),
    zValidator(
      'query',
      z.strictObject({ after: z.coerce.number().int().min(-1).optional() }),
      invalid('?after=<the last seq you hold>'),
    ),
    async (c) => {
      const { id, session } = c.req.valid('param');
      const out = await sessionDetail(id, session, c.req.valid('query').after);
      return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
    },
  );

  projectServerRoutes.post(
    '/:id/servers/sessions/:session/entries',
    sessionParam,
    requiresOnParam('servers.command', 'id'),
    strictBody(serverSessionAppendSchema, SERVER_SESSION_APPEND_SHAPE),
    async (c) => {
      const { id, session } = c.req.valid('param');
      const out = await appendEntries(id, session, c.req.valid('json'));
      return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
    },
  );

  projectServerRoutes.post(
    '/:id/servers/sessions/:session/close',
    sessionParam,
    requiresOnParam('servers.command', 'id'),
    noQuery,
    async (c) => {
      const { id, session } = c.req.valid('param');
      const out = await closeSession(id, session);
      return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
    },
  );

  // ---- Session lines: what the machine's agent runs inside a session (a kubectl argv, a docker exec) ----

  const lineParam = zValidator(
    'param',
    z.object({ id: z.uuid(), line: z.uuid() }),
    invalid('invalid path: /api/projects/<project uuid>/servers/session-lines/<line uuid>'),
  );

  projectServerRoutes.get(
    '/:id/servers/session-lines',
    projectParam,
    requiresOnParam('servers.command', 'id'),
    zValidator('query', serverSessionLineListQuerySchema, invalid(SERVER_SESSION_LINE_LIST_SHAPE)),
    async (c) =>
      c.json({ lines: await linesOfProject(c.req.valid('param').id, c.req.valid('query')) }),
  );

  projectServerRoutes.post(
    '/:id/servers/session-lines',
    projectParam,
    requiresOnParam('servers.command', 'id'),
    strictBody(serverSessionLineOrderSchema, SERVER_SESSION_LINE_ORDER_SHAPE),
    async (c) => {
      const out = await orderLine(c.req.valid('param').id, restActor(c), c.req.valid('json'));
      if (!out.ok) return refused(c, out.refusals, 'SERVER_REFUSED');
      return c.json(out, 'command' in out ? 202 : 201);
    },
  );

  projectServerRoutes.post(
    '/:id/servers/session-lines/:line/claim',
    lineParam,
    requiresOnParam('servers.command', 'id'),
    noQuery,
    async (c) => {
      const { id, line } = c.req.valid('param');
      const out = await claimLine(id, line);
      return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
    },
  );

  projectServerRoutes.post(
    '/:id/servers/session-lines/:line/report',
    lineParam,
    requiresOnParam('servers.command', 'id'),
    strictBody(serverSessionLineReportSchema, SERVER_SESSION_LINE_REPORT_SHAPE),
    async (c) => {
      const { id, line } = c.req.valid('param');
      const out = await reportLine(id, line, c.req.valid('json'));
      return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
    },
  );

  // ---- The Coolify door: a call passed only for the project's own applications ----

  projectServerRoutes.post(
    '/:id/servers/:server/coolify',
    serverParam,
    requiresOnParam('servers.command', 'id'),
    strictBody(serverCoolifyCallSchema, SERVER_COOLIFY_CALL_SHAPE),
    async (c) => {
      const { id, server } = c.req.valid('param');
      const out = await callCoolify(id, server, restActor(c), c.req.valid('json'));
      return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
    },
  );
}
