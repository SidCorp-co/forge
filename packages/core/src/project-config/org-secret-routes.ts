import { orgSecretWriteSchema } from '@forge/contracts/org-secrets';
import { ENV_MANAGE } from '@forge/contracts/variables';
import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import {
  declareOrgSecret,
  readOrgSecretAudit,
  readOrgSecrets,
  removeOrgSecret,
  removeOrgSecretDeclaration,
  writeOrgSecret,
} from './org-secrets.js';
import { SECRET_VALUE_MAX } from './service.js';

const NAME = /^[a-z][a-z0-9-]{0,62}$/;
const named = z.object({ scope: z.string().regex(NAME), name: z.string().regex(NAME) });
const PATH_SAYS =
  'invalid path: the id is a uuid, and a secret scope and name each match ^[a-z][a-z0-9-]{0,62}$';
const paramOf = <T extends z.ZodType>(schema: T) => zValidator('param', schema, invalid(PATH_SAYS));

const ORG_ADMIN = requiresOnParam('org.admin', 'orgId');
const MANAGE = requiresOnParam(ENV_MANAGE, 'id');

export const orgSecretRoutes = new Hono<{ Variables: AuthVars }>();
for (const path of ['/:orgId/secrets', '/:orgId/secrets/*']) {
  orgSecretRoutes.use(path, requireAuth(), assertEmailVerified());
}

const orgParam = z.object({ orgId: z.uuid() });
const orgSecretParam = named.extend({ orgId: z.uuid() });

orgSecretRoutes.get('/:orgId/secrets', paramOf(orgParam), ORG_ADMIN, noQuery, async (c) =>
  c.json(await readOrgSecrets(c.req.valid('param').orgId)),
);

orgSecretRoutes.get('/:orgId/secrets/events', paramOf(orgParam), ORG_ADMIN, noQuery, async (c) =>
  c.json(await readOrgSecretAudit(c.req.valid('param').orgId)),
);

orgSecretRoutes.put(
  '/:orgId/secrets/:scope/:name',
  paramOf(orgSecretParam),
  ORG_ADMIN,
  strictBody(
    orgSecretWriteSchema(SECRET_VALUE_MAX),
    "{ value } creates the org's shared secret or replaces its value (REQ-155)",
  ),
  async (c) =>
    c.json(
      await writeOrgSecret({
        ...c.req.valid('param'),
        userId: c.get('userId'),
        value: c.req.valid('json').value,
      }),
    ),
);

orgSecretRoutes.delete(
  '/:orgId/secrets/:scope/:name',
  paramOf(orgSecretParam),
  ORG_ADMIN,
  noQuery,
  async (c) => c.json(await removeOrgSecret({ ...c.req.valid('param'), userId: c.get('userId') })),
);

export const projectOrgSecretRoutes = new Hono<{ Variables: AuthVars }>();
projectOrgSecretRoutes.use('/:id/org-secrets/*', requireAuth(), assertEmailVerified());

const declarationParam = named.extend({ id: z.uuid() });

projectOrgSecretRoutes.put(
  '/:id/org-secrets/:scope/:name',
  paramOf(declarationParam),
  MANAGE,
  noQuery,
  async (c) => {
    const { id, scope, name } = c.req.valid('param');
    return c.json(await declareOrgSecret({ projectId: id, userId: c.get('userId'), scope, name }));
  },
);

projectOrgSecretRoutes.delete(
  '/:id/org-secrets/:scope/:name',
  paramOf(declarationParam),
  MANAGE,
  noQuery,
  async (c) => {
    const { id, scope, name } = c.req.valid('param');
    return c.json(
      await removeOrgSecretDeclaration({ projectId: id, userId: c.get('userId'), scope, name }),
    );
  },
);
