// The REST door of a project's server catalogue (ISS-1847, REQ-126): a master or a person reads the
// machines and what each allows, an admin declares, changes and removes them, and a command's target
// is resolved against the project's own declared machines. Each route validates, calls one function,
// and answers.

import {
  SERVER_ACCESS_DROPPED_SHAPE,
  SERVER_ACCESS_LIST_SHAPE,
  SERVER_ACCESS_REPORT_SHAPE,
  SERVER_ACCESS_REQUEST_SHAPE,
  SERVER_AUTO_GRANT_LIST_SHAPE,
  SERVER_AUTO_GRANT_SHAPE,
  SERVER_COMMAND_DECISION_SHAPE,
  SERVER_COMMAND_LIST_SHAPE,
  SERVER_COMMAND_REPORT_SHAPE,
  SERVER_COMMAND_SHAPE,
  SERVER_CREATE_SHAPE,
  SERVER_PARITY_SHAPE,
  SERVER_RESOLVE_SHAPE,
  SERVER_SERVICE_CREATE_SHAPE,
  SERVER_SERVICE_UPDATE_SHAPE,
  SERVER_UPDATE_SHAPE,
  serverAccessDroppedSchema,
  serverAccessListQuerySchema,
  serverAccessReportSchema,
  serverAccessRequestSchema,
  serverAutoGrantListQuerySchema,
  serverAutoGrantRequestSchema,
  serverCommandDecisionSchema,
  serverCommandListQuerySchema,
  serverCommandReportSchema,
  serverCommandRequestSchema,
  serverCreateRequestSchema,
  serverParityRequestSchema,
  serverResolveRequestSchema,
  serverServiceCreateSchema,
  serverServiceUpdateSchema,
  serverUpdateRequestSchema,
} from '@forge/contracts/servers';
import { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresByRule, requiresOnParam } from '../permissions/index.js';
import {
  accessOfProject,
  approveAccess,
  claimAccess,
  droppedAccess,
  rejectAccess,
  reportAccess,
  requestAccess,
  revokeAccess,
} from './access.js';
import { mayRevokeAccess } from './access-standing.js';
import { isAgentPass, recordAgentPass } from './agent-heartbeat.js';
import { registerBrokerRoutes } from './broker-routes.js';
import { commandCursorRefusal } from './command-cursor.js';
import {
  approveCommand,
  claimCommand,
  commandsOfProject,
  orderCommand,
  rejectCommand,
  reportCommand,
} from './commands.js';
import { registerDataReadRoutes } from './data-read-routes.js';
import { registerDeclaredReadRoutes } from './declared-read-routes.js';
import { grantAuto, grantsOfProject, revokeAuto } from './grants.js';
import { metricsOfServer } from './metrics.js';
import { parityOf } from './parity.js';
import { serversOfProject } from './read.js';
import {
  addService,
  changeServer,
  declareServer,
  removeServer,
  removeService,
  resolveServer,
} from './service.js';
import { setServiceEnvironment } from './service-environment.js';
import { registerSessionRoutes } from './session-routes.js';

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

registerDeclaredReadRoutes(projectServerRoutes);

projectServerRoutes.get(
  '/:id/servers',
  projectParam,
  requiresOnParam('servers.read', 'id'),
  noQuery,
  async (c) => c.json({ servers: await serversOfProject(c.req.valid('param').id) }),
);

projectServerRoutes.get(
  '/:id/servers/:server/metrics',
  serverParam,
  requiresOnParam('servers.read', 'id'),
  noQuery,
  async (c) => {
    const { id, server } = c.req.valid('param');
    const out = await metricsOfServer(id, server);
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.post(
  '/:id/servers',
  projectParam,
  requiresOnParam('project.admin', 'id'),
  strictBody(serverCreateRequestSchema, SERVER_CREATE_SHAPE),
  async (c) => {
    const out = await declareServer(c.req.valid('param').id, c.req.valid('json'), restActor(c));
    return out.ok ? c.json(out, 201) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

// Read-only: whether the tool Forge replaces carries a target the catalogue does not (BC-10).
projectServerRoutes.post(
  '/:id/servers/parity',
  projectParam,
  requiresOnParam('servers.read', 'id'),
  strictBody(serverParityRequestSchema, SERVER_PARITY_SHAPE),
  async (c) => {
    const rows = parityOf(
      c.req.valid('json').targets,
      await serversOfProject(c.req.valid('param').id),
    );
    return c.json({ complete: rows.every((r) => r.gaps.length === 0), targets: rows });
  },
);

projectServerRoutes.post(
  '/:id/servers/resolve',
  projectParam,
  requiresOnParam('servers.command', 'id'),
  strictBody(serverResolveRequestSchema, SERVER_RESOLVE_SHAPE),
  async (c) => {
    const out = await resolveServer(
      c.req.valid('param').id,
      c.req.valid('json').server,
      c.req.valid('json').service,
    );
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
    const out = await changeServer(id, server, c.req.valid('json'), restActor(c));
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
    const out = await removeServer(id, server, restActor(c));
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

// ---- Services: what runs inside a machine, each owned by one project (BC-29) ----

const serviceParam = zValidator(
  'param',
  z.object({
    id: z.uuid(),
    server: z.string().trim().min(1).max(200),
    service: z.string().trim().min(1).max(200),
  }),
  invalid(
    'invalid path: /api/projects/<project uuid>/servers/<server name>/services/<service name>',
  ),
);

projectServerRoutes.post(
  '/:id/servers/:server/services',
  serverParam,
  requiresOnParam('project.admin', 'id'),
  strictBody(serverServiceCreateSchema, SERVER_SERVICE_CREATE_SHAPE),
  async (c) => {
    const { id, server } = c.req.valid('param');
    const out = await addService(id, server, c.req.valid('json'), restActor(c));
    return out.ok ? c.json(out, 201) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.patch(
  '/:id/servers/:server/services/:service',
  serviceParam,
  requiresOnParam('project.admin', 'id'),
  strictBody(serverServiceUpdateSchema, SERVER_SERVICE_UPDATE_SHAPE),
  async (c) => {
    const { id, server, service } = c.req.valid('param');
    const { environment } = c.req.valid('json');
    const out = await setServiceEnvironment(id, server, service, environment, restActor(c));
    if (!out.ok) return refused(c, out.refusals, 'SERVER_REFUSED');
    return c.json(out, 'command' in out ? 202 : 200);
  },
);

projectServerRoutes.delete(
  '/:id/servers/:server/services/:service',
  serviceParam,
  requiresOnParam('project.admin', 'id'),
  noQuery,
  async (c) => {
    const { id, server, service } = c.req.valid('param');
    const out = await removeService(id, server, service, restActor(c));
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
  async (c) => {
    const query = c.req.valid('query');
    const bad = commandCursorRefusal(query.before);
    if (bad) return refused(c, [bad], 'SERVER_REFUSED');
    const projectId = c.req.valid('param').id;
    const pass = isAgentPass(query, restActor(c).agency);
    if (pass) await recordAgentPass(projectId);
    return c.json(await commandsOfProject(projectId, { ...query, ownOnly: pass }));
  },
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

projectServerRoutes.post(
  '/:id/servers/commands/:command/approve',
  commandParam,
  requiresOnParam('servers.approve', 'id'),
  strictBody(serverCommandDecisionSchema, SERVER_COMMAND_DECISION_SHAPE),
  async (c) => {
    const { id, command } = c.req.valid('param');
    const out = await approveCommand(id, command, restActor(c), c.req.valid('json').note);
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.post(
  '/:id/servers/commands/:command/reject',
  commandParam,
  requiresOnParam('servers.approve', 'id'),
  strictBody(serverCommandDecisionSchema, SERVER_COMMAND_DECISION_SHAPE),
  async (c) => {
    const { id, command } = c.req.valid('param');
    const out = await rejectCommand(id, command, restActor(c), c.req.valid('json').note);
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.post(
  '/:id/servers/commands/:command/claim',
  commandParam,
  requiresOnParam('servers.command', 'id'),
  noQuery,
  async (c) => {
    const { id, command } = c.req.valid('param');
    const out = await claimCommand(id, command);
    c.header('Cache-Control', 'no-store');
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
      grants: await grantsOfProject(
        c.req.valid('param').id,
        c.req.valid('query').all === 'true',
        new Date(),
        c.req.valid('query').mine === 'true' ? restActor(c).id : undefined,
      ),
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

// ---- Scoped access grants: a read-only database account or a token for named apps ----

const accessParam = zValidator(
  'param',
  z.object({ id: z.uuid(), grant: z.uuid() }),
  invalid('invalid path: /api/projects/<project uuid>/servers/access-grants/<grant uuid>'),
);

projectServerRoutes.get(
  '/:id/servers/access-grants',
  projectParam,
  requiresOnParam('servers.read', 'id'),
  zValidator('query', serverAccessListQuerySchema, invalid(SERVER_ACCESS_LIST_SHAPE)),
  async (c) => {
    const { mine, ...filter } = c.req.valid('query');
    return c.json({
      grants: await accessOfProject(c.req.valid('param').id, {
        ...filter,
        granteeId: mine === 'true' ? restActor(c).id : undefined,
      }),
    });
  },
);

projectServerRoutes.post(
  '/:id/servers/access-grants',
  projectParam,
  requiresOnParam('servers.command', 'id'),
  strictBody(serverAccessRequestSchema, SERVER_ACCESS_REQUEST_SHAPE),
  async (c) => {
    const out = await requestAccess(c.req.valid('param').id, restActor(c), c.req.valid('json'));
    return out.ok ? c.json(out, 201) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.post(
  '/:id/servers/access-grants/:grant/approve',
  accessParam,
  requiresOnParam('servers.approve', 'id'),
  strictBody(serverCommandDecisionSchema, SERVER_COMMAND_DECISION_SHAPE),
  async (c) => {
    const { id, grant } = c.req.valid('param');
    const out = await approveAccess(id, grant, restActor(c), c.req.valid('json').note);
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.post(
  '/:id/servers/access-grants/:grant/reject',
  accessParam,
  requiresOnParam('servers.approve', 'id'),
  strictBody(serverCommandDecisionSchema, SERVER_COMMAND_DECISION_SHAPE),
  async (c) => {
    const { id, grant } = c.req.valid('param');
    const out = await rejectAccess(id, grant, restActor(c), c.req.valid('json').note);
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.post(
  '/:id/servers/access-grants/:grant/claim',
  accessParam,
  requiresOnParam('servers.command', 'id'),
  noQuery,
  async (c) => {
    const { id, grant } = c.req.valid('param');
    const out = await claimAccess(id, grant);
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.post(
  '/:id/servers/access-grants/:grant/report',
  accessParam,
  requiresOnParam('servers.command', 'id'),
  strictBody(serverAccessReportSchema, SERVER_ACCESS_REPORT_SHAPE),
  async (c) => {
    const { id, grant } = c.req.valid('param');
    const out = await reportAccess(id, grant, c.req.valid('json'));
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.post(
  '/:id/servers/access-grants/:grant/dropped',
  accessParam,
  requiresOnParam('servers.command', 'id'),
  strictBody(serverAccessDroppedSchema, SERVER_ACCESS_DROPPED_SHAPE),
  async (c) => {
    const { id, grant } = c.req.valid('param');
    const out = await droppedAccess(id, grant, c.req.valid('json'));
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

projectServerRoutes.delete(
  '/:id/servers/access-grants/:grant',
  accessParam,
  requiresByRule(
    'servers/access-standing.ts:mayRevokeAccess',
    "the grant's own grantee gives it back with no approval (ISS-1961); another account's grant needs servers.approve",
    { permission: 'servers.read', param: 'id' },
  ),
  noQuery,
  async (c) => {
    const { id, grant } = c.req.valid('param');
    await mayRevokeAccess(id, grant, restActor(c));
    const out = await revokeAccess(id, grant, restActor(c));
    return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
  },
);

registerSessionRoutes(projectServerRoutes);
registerBrokerRoutes(projectServerRoutes);
registerDataReadRoutes(projectServerRoutes);
