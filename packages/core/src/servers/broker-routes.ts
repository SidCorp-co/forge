// The REST doors of the broker relay (ISS-1960): a grantee's deploy and logs calls, relayed by core
// to the infra agent under its active `app_token` grant (`broker-relay.ts`), registered onto the
// server catalogue's router beside its other doors.

import {
  SERVER_BROKER_DEPLOY_SHAPE,
  SERVER_BROKER_LOGS_SHAPE,
  serverBrokerDeploySchema,
  serverBrokerLogsQuerySchema,
} from '@forge/contracts/servers';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, restActor } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { relayBrokerCall } from './broker-relay.js';

const appParam = zValidator(
  'param',
  z.object({ id: z.uuid(), app: z.string().trim().min(1).max(128) }),
  invalid('invalid path: /api/projects/<project uuid>/servers/broker/<app name>/deploy'),
);

export function registerBrokerRoutes(projectServerRoutes: Hono<{ Variables: AuthVars }>): void {
  projectServerRoutes.post(
    '/:id/servers/broker/:app/deploy',
    appParam,
    requiresOnParam('servers.command', 'id'),
    strictBody(serverBrokerDeploySchema, SERVER_BROKER_DEPLOY_SHAPE),
    async (c) => {
      const { id, app } = c.req.valid('param');
      const out = await relayBrokerCall({
        projectId: id,
        actor: restActor(c),
        grantId: c.req.valid('json').grantId,
        app,
        operation: 'deploy',
      });
      return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
    },
  );

  projectServerRoutes.get(
    '/:id/servers/broker/:app/logs',
    appParam,
    requiresOnParam('servers.command', 'id'),
    zValidator('query', serverBrokerLogsQuerySchema, invalid(SERVER_BROKER_LOGS_SHAPE)),
    async (c) => {
      const { id, app } = c.req.valid('param');
      const { grantId, tail } = c.req.valid('query');
      const out = await relayBrokerCall({
        projectId: id,
        actor: restActor(c),
        grantId,
        app,
        operation: 'logs',
        tail,
      });
      return out.ok ? c.json(out) : refused(c, out.refusals, 'SERVER_REFUSED');
    },
  );
}
