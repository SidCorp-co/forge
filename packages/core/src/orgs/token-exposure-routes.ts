import { TOKEN_EXPOSURE_ACTS, tokenExposureRequestSchema } from '@forge/contracts/token-exposure';
import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { actOnExposedToken, readTokenExposureEvents } from './token-exposure.js';

const orgParam = zValidator(
  'param',
  z.object({ orgId: z.uuid() }),
  invalid('invalid path: the organization id is a uuid'),
);
// permission is weighed before the body is read, so a refused caller learns nothing of any token (BC-3)
const ORG_ADMIN = requiresOnParam('org.admin', 'orgId');

export const tokenExposureRoutes = new Hono<{ Variables: AuthVars }>();
for (const path of ['/:orgId/token-exposure', '/:orgId/token-exposure/*']) {
  tokenExposureRoutes.use(path, requireAuth(), assertEmailVerified());
}

tokenExposureRoutes.get('/:orgId/token-exposure', orgParam, ORG_ADMIN, noQuery, async (c) =>
  c.json(await readTokenExposureEvents(c.req.valid('param').orgId)),
);

for (const act of TOKEN_EXPOSURE_ACTS) {
  tokenExposureRoutes.post(
    `/:orgId/token-exposure/${act}`,
    orgParam,
    ORG_ADMIN,
    strictBody(
      tokenExposureRequestSchema,
      '{ prefix } is the first characters of the exposed token, never the whole token (REQ-131)',
    ),
    async (c) =>
      c.json(
        await actOnExposedToken({
          orgId: c.req.valid('param').orgId,
          actorId: c.get('userId'),
          prefix: c.req.valid('json').prefix,
          act,
        }),
      ),
  );
}
