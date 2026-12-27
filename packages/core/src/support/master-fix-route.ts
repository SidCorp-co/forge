import {
  supportMasterFixAgreeRequestSchema,
  supportMasterFixRequestSchema,
  supportMasterSecretLinkRequestSchema,
} from '@forge/contracts/support-channel';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, restActor } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { agreeAsMaster, declaredFixesOf, proposeAsMaster } from './master-fix.js';
import { secretLinkAsMaster } from './master-secret-link.js';

const param = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: a project uuid'),
);

export function mountMasterFixRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  routes.get(
    '/:id/support/master-fixes',
    param,
    requiresOnParam('project.write', 'id'),
    zValidator(
      'query',
      z.strictObject({ rid: z.string().trim().min(1).max(200) }),
      invalid('invalid query: { rid: the room, one its project voices }'),
    ),
    async (c) => {
      const out = await declaredFixesOf(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('query').rid,
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
  routes.post(
    '/:id/support/master-fixes',
    param,
    requiresOnParam('project.write', 'id'),
    strictBody(
      supportMasterFixRequestSchema,
      '{ rid: the room, thread, tool: the declared act, args?: its arguments, asker: their chat account id, message: the id of their message asking for it, project?: the declaring project\u2019s slug }',
    ),
    async (c) => {
      const out = await proposeAsMaster(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value, 201);
    },
  );
  routes.post(
    '/:id/support/master-fixes/agree',
    param,
    requiresOnParam('project.write', 'id'),
    strictBody(
      supportMasterFixAgreeRequestSchema,
      '{ rid: the room, thread, proposal: its handle, message: the id of the answer that agrees or declines, decision?: agree | decline }',
    ),
    async (c) => {
      const out = await agreeAsMaster(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
  routes.post(
    '/:id/support/master-secret-links',
    param,
    requiresOnParam('project.write', 'id'),
    strictBody(
      supportMasterSecretLinkRequestSchema,
      '{ rid: the voiced room, thread, why, project?, kind: variable, environment, key | kind: testing, profile, actor | service | kind: integration, provider; shape?, example?, presign? }',
    ),
    async (c) => {
      const out = await secretLinkAsMaster(
        {
          userId: c.get('userId'),
          projectId: c.req.valid('param').id,
          agency: restActor(c).agency,
        },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value, 201);
    },
  );
}
