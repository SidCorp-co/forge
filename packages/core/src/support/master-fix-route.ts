import {
  supportMasterFixAgreeRequestSchema,
  supportMasterFixRequestSchema,
  supportMasterSecretLinkRequestSchema,
} from '@forge/contracts/support-channel';
import { FILTERED } from '@forge/observability';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, restActor } from '../middleware/auth.js';
import { invalid, noQuery, rawBody, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { SECRET_VALUE_MAX } from '../project-config/index.js';
import { agreeAsMaster, declaredFixesOf, proposeAsMaster } from './master-fix.js';
import { grantedAsks, writeUnderGrant } from './master-secret-grants.js';
import { secretLinkAsMaster } from './master-secret-link.js';

const param = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: a project uuid'),
);

const askParam = zValidator(
  'param',
  z.object({ id: z.uuid(), ask: z.uuid() }),
  invalid(
    'invalid path: your project uuid and a granted request uuid, as master-secret-grants lists it',
  ),
);

const writer = (c: Context<{ Variables: AuthVars }>, projectId: string) => {
  const actor = restActor(c);
  return { userId: actor.id, projectId, agency: actor.agency, tokenId: actor.tokenId };
};

const grantRefused = (c: Context, code: string, detail: string) =>
  refused(c, [{ code, path: '/value', detail }], 'SUPPORT_REFUSED');

const tooLong = (c: Context) =>
  grantRefused(
    c,
    'SUPPORT_SECRET_WRITE_TOO_LONG',
    `a secret holds at most ${SECRET_VALUE_MAX} characters; nothing was written, and the grant still holds.`,
  );

function mountSecretGrantRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  routes.get(
    '/:id/support/master-secret-grants',
    param,
    requiresOnParam('project.write', 'id'),
    noQuery,
    async (c) => {
      const out = await grantedAsks(writer(c, c.req.valid('param').id));
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
  routes.put(
    '/:id/support/master-secret-grants/:ask',
    askParam,
    requiresOnParam('project.write', 'id'),
    rawBody(
      'application/octet-stream',
      "The secret's value itself, as a file's bytes (curl --data-binary @file); one closing newline is the file's and is dropped. Its slot comes from the granted request.",
    ),
    bodyLimit({ maxSize: SECRET_VALUE_MAX * 4 + 2, onError: (c) => tooLong(c) }),
    async (c) => {
      const { id, ask } = c.req.valid('param');
      const value = (await c.req.text()).replace(/\r?\n$/, '');
      if (value.length > SECRET_VALUE_MAX) return tooLong(c);
      if (value === '' || value === FILTERED) {
        return grantRefused(
          c,
          'SUPPORT_SECRET_WRITE_EMPTY',
          'the body holds no value: PUT the value itself, e.g. curl -X PUT --data-binary @<file>. Nothing was written, and the grant still holds.',
        );
      }
      const out = await writeUnderGrant(writer(c, id), ask, value);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
}

export function mountMasterFixRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  mountSecretGrantRoutes(routes);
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
      '{ rid: the voiced room, thread, why, project?, kind: variable, environment, key | kind: testing, profile, actor | service | kind: integration, provider; shape?, example?, presign?, hours?, grant? }',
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
