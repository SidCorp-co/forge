import {
  ADOPTED_SESSIONS_SHAPE,
  type AdoptedSessionsList,
  type AdoptedSessionsResponse,
  adoptedSessionsRequestSchema,
} from '@forge/contracts/adopted-sessions';
import {
  MASTER_STANDING_SHAPE,
  masterStandingRequestSchema,
} from '@forge/contracts/master-failure';
import {
  MASTER_DIALOG_SHAPE,
  MASTER_PANE_SHAPE,
  MASTER_PASS_SHAPE,
  MASTER_SESSION_SHAPE,
  type MasterPaneResponse,
  type MasterPassResponse,
  type MasterPassSettleResponse,
  type MasterSessionResponse,
  masterDialogRequestSchema,
  masterPaneRequestSchema,
  masterPassRequestSchema,
  masterSessionRequestSchema,
} from '@forge/contracts/master-standing';
import {
  MASTER_VERDICT_SHAPE,
  type MasterVerdictAnswer,
  masterVerdictRequestSchema,
} from '@forge/contracts/master-verdict';
import {
  REGISTERED_AGENTS_SHAPE,
  type RegisteredAgentsResponse,
  registeredAgentsRequestSchema,
} from '@forge/contracts/registered-agents';
import { Hono } from 'hono';
import { z } from 'zod';
import { assertDeviceBoundToProject } from '../devices/index.js';
import { refused } from '../lib/refusal.js';
import { type DeviceVars, requireDevice } from '../middleware/require-device.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresNoPermission } from '../permissions/index.js';
import { listAdoptedSessions, recordAdoptedSessions } from './adopted-sessions.js';
import { forgetRegisteredAgent, recordRegisteredAgents } from './registered-agents.js';
import {
  declareMasterSession,
  judgeMaster,
  openMasterPass,
  recordMasterDialog,
  recordMasterPane,
  settleMasterPass,
} from './service.js';
import { reportStandDown, reportStandUp } from './stand-down.js';

export const deviceMasterRoutes = new Hono<{ Variables: DeviceVars }>();

// the paired box is the whole credential; the service refuses a project, session or pass the box
// does not hold, a data rule each read selects by the device
const BOX_OWN = requiresNoPermission(
  'a paired box acts for its own master session, on a project it serves; the service refuses one it does not hold',
);

deviceMasterRoutes.post(
  '/me/master-session',
  requireDevice(),
  BOX_OWN,
  strictBody(masterSessionRequestSchema, MASTER_SESSION_SHAPE),
  async (c) => {
    const body = c.req.valid('json');
    const outcome = await declareMasterSession({
      deviceId: c.get('device').id,
      projectId: body.projectId,
      name: body.name,
      maxJobPanes: body.maxJobPanes,
      maxSubagents: body.maxSubagents,
    });
    if (!outcome.ok) return refused(c, outcome.refusals, 'MASTER_REFUSED');
    return c.json(outcome.session satisfies MasterSessionResponse);
  },
);

deviceMasterRoutes.post(
  '/me/master-session/pass',
  requireDevice(),
  BOX_OWN,
  strictBody(masterPassRequestSchema, MASTER_PASS_SHAPE),
  async (c) => {
    const body = c.req.valid('json');
    const deviceId = c.get('device').id;
    if (body.op === 'open') {
      const opened = await openMasterPass({
        deviceId,
        sessionId: body.sessionId,
        verb: body.verb,
        issueKey: body.issueKey ?? null,
        trigger: body.trigger ?? 'nudge',
        model: body.model ?? null,
      });
      if (!opened.ok) return refused(c, opened.refusals, 'MASTER_REFUSED');
      return c.json({ pass: opened.pass } satisfies MasterPassResponse, 201);
    }
    const settled = await settleMasterPass({
      deviceId,
      sessionId: body.sessionId,
      passId: body.passId,
      facts: body.facts,
    });
    if (!settled.ok) return refused(c, settled.refusals, 'MASTER_REFUSED');
    return c.json(settled.settled satisfies MasterPassSettleResponse);
  },
);

deviceMasterRoutes.post(
  '/me/master-session/dialog',
  requireDevice(),
  BOX_OWN,
  strictBody(masterDialogRequestSchema, MASTER_DIALOG_SHAPE),
  async (c) => {
    const body = c.req.valid('json');
    await recordMasterDialog({
      deviceId: c.get('device').id,
      sessionId: body.sessionId,
      dialog: body.dialog,
      stop: body.stop,
    });
    return c.json({ sessionId: body.sessionId, dialog: body.dialog });
  },
);

// the master's beat carries what its pane's hooks say between passes (ISS-951); a box that predates
// it sends none, and its standing reads the pane as of its last pass
deviceMasterRoutes.post(
  '/me/master-session/pane',
  requireDevice(),
  BOX_OWN,
  strictBody(masterPaneRequestSchema, MASTER_PANE_SHAPE),
  async (c) => {
    const body = c.req.valid('json');
    const { changed } = await recordMasterPane({
      deviceId: c.get('device').id,
      sessionId: body.sessionId,
      pane: body.pane,
    });
    return c.json({ sessionId: body.sessionId, changed } satisfies MasterPaneResponse);
  },
);

deviceMasterRoutes.post(
  '/me/master-session/verdict',
  requireDevice(),
  BOX_OWN,
  strictBody(masterVerdictRequestSchema, MASTER_VERDICT_SHAPE),
  async (c) => {
    const body = c.req.valid('json');
    const answer = await judgeMaster({
      deviceId: c.get('device').id,
      projectId: body.projectId,
      runnerId: body.runnerId,
      facts: body.facts,
    });
    return c.json(answer satisfies MasterVerdictAnswer);
  },
);

// the owner's stand-down and stand-up, told by the box the moment it records them (ISS-1639): core
// reads the stand-down as a fact it holds, so the stall reader, the system read and a replacement
// asked of the project all say stood down and not that the driver is gone
deviceMasterRoutes.post(
  '/me/master-standing',
  requireDevice(),
  BOX_OWN,
  strictBody(masterStandingRequestSchema, MASTER_STANDING_SHAPE),
  async (c) => {
    const body = c.req.valid('json');
    const deviceId = c.get('device').id;
    await assertDeviceBoundToProject(deviceId, body.projectId);
    if (body.op === 'down') {
      await reportStandDown({ deviceId, projectId: body.projectId, by: body.by, why: body.why });
    } else {
      await reportStandUp({ deviceId, projectId: body.projectId });
    }
    return c.json({ projectId: body.projectId, op: body.op });
  },
);

deviceMasterRoutes.post(
  '/me/adopted-sessions',
  requireDevice(),
  BOX_OWN,
  strictBody(adoptedSessionsRequestSchema, ADOPTED_SESSIONS_SHAPE),
  async (c) => {
    const body = c.req.valid('json');
    const answer = await recordAdoptedSessions({
      deviceId: c.get('device').id,
      sessions: body.sessions,
    });
    return c.json(answer satisfies AdoptedSessionsResponse);
  },
);

deviceMasterRoutes.get('/me/adopted-sessions', requireDevice(), BOX_OWN, noQuery, async (c) => {
  const sessions = await listAdoptedSessions({ deviceId: c.get('device').id });
  return c.json({ sessions } satisfies AdoptedSessionsList);
});

// the agent sessions that are not Claude Code this box registered (ISS-2414): the first report is
// the registration, each later one keeps its last turn and state current
deviceMasterRoutes.post(
  '/me/registered-agents',
  requireDevice(),
  BOX_OWN,
  strictBody(registeredAgentsRequestSchema, REGISTERED_AGENTS_SHAPE),
  async (c) => {
    const out = await recordRegisteredAgents({
      deviceId: c.get('device').id,
      agents: c.req.valid('json').agents,
    });
    if (!out.ok) return refused(c, out.refusals, 'REGISTERED_AGENT_REFUSED');
    return c.json(out.value satisfies RegisteredAgentsResponse);
  },
);

deviceMasterRoutes.delete(
  '/me/registered-agents/:name',
  requireDevice(),
  BOX_OWN,
  zValidator(
    'param',
    z.strictObject({ name: z.string().min(1).max(64) }),
    invalid('invalid path: /api/devices/me/registered-agents/<name>'),
  ),
  noQuery,
  async (c) => {
    const out = await forgetRegisteredAgent(c.get('device').id, c.req.valid('param').name);
    if (!out.ok) return refused(c, out.refusals, 'REGISTERED_AGENT_REFUSED');
    return c.json(out.value);
  },
);
