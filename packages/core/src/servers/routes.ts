// The REST door of a project's server catalogue (ISS-1847, REQ-126): a master or a person reads the
// machines and what each allows, an admin declares, changes and removes them, and a command's target
// is resolved against the project's own declared machines. Each route validates, calls one function,
// and answers.

import {
  SERVER_AUTO_GRANT_LIST_SHAPE,
  SERVER_AUTO_GRANT_SHAPE,
  SERVER_COMMAND_DECISION_SHAPE,
  SERVER_COMMAND_LIST_SHAPE,
  SERVER_COMMAND_REPORT_SHAPE,
  SERVER_COMMAND_SHAPE,
  SERVER_CREATE_SHAPE,
  SERVER_RESOLVE_SHAPE,
  SERVER_UPDATE_SHAPE,
  serverAutoGrantListQuerySchema,
  serverAutoGrantRequestSchema,
  serverCommandDecisionSchema,
  serverCommandListQuerySchema,
  serverCommandReportSchema,
  serverCommandRequestSchema,
  serverCreateRequestSchema,
  serverResolveRequestSchema,
  serverUpdateRequestSchema,
} from '@forge/contracts/servers';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import {
  approveCommand,
  claimCommand,
  commandsOfProject,
  orderCommand,
  rejectCommand,
  reportCommand,
} from './commands.js';
import { grantAuto, grantsOfProject, revokeAuto } from './grants.js';
import { serversOfProject } from './read.js';
import { changeServer, declareServer, removeServer, resolveServer } from './service.js';

export const projectServerRoutes = new Hono<{ Variables: AuthVars }>();

for (const path of ['/:id/servers', '/:id/servers/*']) {
  projectServerRoutes.use(path, requireAuth(), assertEmailVerified());
}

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

projectServerRoutes.get(
  '/:id/servers',
  projectParam,
  requiresOnParam('servers.read', 'id'),
  noQuery,
  async (c) => c.json({ servers: await serversOfProject(c.req.valid('param').id) }),
);

projectServerRoutes.post(
  '/:id/servers',
  projectParam,
  requiresOnParam('project.admin', 'id'),
  strictBody(serverCreateRequestSchema, SERVER_CREATE_SHAPE),
  async (c) => {
    const out = await declareServer(c.req.valid('param').id, c.req.valid('json'));
    return out.ok ? c.json(out, 201) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.post(
  '/:id/servers/resolve',
  projectParam,
  requiresOnParam('servers.command', 'id'),
  strictBody(serverResolveRequestSchema, SERVER_RESOLVE_SHAPE),
  async (c) => {
    const out = await resolveServer(c.req.valid('param').id, c.req.valid('json').server);
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.patch(
  '/:id/servers/:server',
  serverParam,
  requiresOnParam('project.admin', 'id'),
  strictBody(serverUpdateRequestSchema, SERVER_UPDATE_SHAPE),
  async (c) => {
    const { id, server } = c.req.valid('param');
    const out = await changeServer(id, server, c.req.valid('json'));
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.delete(
  '/:id/servers/:server',
  serverParam,
  requiresOnParam('project.admin', 'id'),
  noQuery,
  async (c) => {
    const { id, server } = c.req.valid('param');
    const out = await removeServer(id, server);
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

// ---- Commands: the history ledger and the approval gate ----

const commandParam = zValidator(
  'param',
  z.object({ id: z.uuid(), command: z.uuid() }),
  invalid('invalid path: /api/projects/<project uuid>/servers/commands/<command uuid>'),
);

projectServerRoutes.get(
  '/:id/servers/commands',
  projectParam,
  requiresOnParam('servers.read', 'id'),
  zValidator('query', serverCommandListQuerySchema, invalid(SERVER_COMMAND_LIST_SHAPE)),
  async (c) =>
    c.json({ commands: await commandsOfProject(c.req.valid('param').id, c.req.valid('query')) }),
);

projectServerRoutes.post(
  '/:id/servers/commands',
  projectParam,
  requiresOnParam('servers.command', 'id'),
  strictBody(serverCommandRequestSchema, SERVER_COMMAND_SHAPE),
  async (c) => {
    const actor = restActor(c);
    const out = await orderCommand(c.req.valid('param').id, actor, c.req.valid('json'));
    return out.ok ? c.json(out, 201) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

const decisionRoute =
  (decide: typeof approveCommand) => async (c: Context<{ Variables: AuthVars }>) => {
    const { id, command } = (
      c.req as unknown as { valid(t: 'param'): { id: string; command: string } }
    ).valid('param');
    const body = (c.req as unknown as { valid(t: 'json'): { note?: string } }).valid('json');
    const out = await decide(id, command, restActor(c), body.note);
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  };

projectServerRoutes.post(
  '/:id/servers/commands/:command/approve',
  commandParam,
  requiresOnParam('servers.approve', 'id'),
  strictBody(serverCommandDecisionSchema, SERVER_COMMAND_DECISION_SHAPE),
  decisionRoute(approveCommand),
);

projectServerRoutes.post(
  '/:id/servers/commands/:command/reject',
  commandParam,
  requiresOnParam('servers.approve', 'id'),
  strictBody(serverCommandDecisionSchema, SERVER_COMMAND_DECISION_SHAPE),
  decisionRoute(rejectCommand),
);

projectServerRoutes.post(
  '/:id/servers/commands/:command/claim',
  commandParam,
  requiresOnParam('servers.command', 'id'),
  noQuery,
  async (c) => {
    const { id, command } = c.req.valid('param');
    const out = await claimCommand(id, command);
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.post(
  '/:id/servers/commands/:command/report',
  commandParam,
  requiresOnParam('servers.command', 'id'),
  strictBody(serverCommandReportSchema, SERVER_COMMAND_REPORT_SHAPE),
  async (c) => {
    const { id, command } = c.req.valid('param');
    const out = await reportCommand(id, command, c.req.valid('json'));
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

// ---- Auto grants ----

projectServerRoutes.get(
  '/:id/servers/auto-grants',
  projectParam,
  requiresOnParam('servers.read', 'id'),
  zValidator('query', serverAutoGrantListQuerySchema, invalid(SERVER_AUTO_GRANT_LIST_SHAPE)),
  async (c) =>
    c.json({
      grants: await grantsOfProject(c.req.valid('param').id, c.req.valid('query').all === 'true'),
    }),
);

projectServerRoutes.post(
  '/:id/servers/auto-grants',
  projectParam,
  requiresOnParam('servers.approve', 'id'),
  strictBody(serverAutoGrantRequestSchema, SERVER_AUTO_GRANT_SHAPE),
  async (c) => {
    const out = await grantAuto(c.req.valid('param').id, restActor(c), c.req.valid('json'));
    return out.ok ? c.json(out, 201) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.delete(
  '/:id/servers/auto-grants/:grant',
  zValidator(
    'param',
    z.object({ id: z.uuid(), grant: z.uuid() }),
    invalid('invalid path: /api/projects/<project uuid>/servers/auto-grants/<grant uuid>'),
  ),
  requiresOnParam('servers.approve', 'id'),
  noQuery,
  async (c) => {
    const { id, grant } = c.req.valid('param');
    const out = await revokeAuto(id, grant, restActor(c));
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);
