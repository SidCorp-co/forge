// A named secret's old address, `variables/secrets/:scope/:name` (ISS-2321): an entry of the one
// variables route since ISS-2411, so a write here is refused by name with the call that replaces it.

import { secretRefOf } from '@forge/contracts/project-config';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { namedSecretMergeDoor, namedSecretWriteDoor } from './named-secret-door.js';
import { namedSecretRow } from './variables-store.js';

export const variableSecretRoutes = new Hono<{ Variables: AuthVars }>();

const NAME = /^[a-z][a-z0-9-]{0,62}$/;
const secretParam = zValidator(
  'param',
  z.object({ id: z.uuid(), scope: z.string().regex(NAME), name: z.string().regex(NAME) }),
  invalid(
    'invalid path: the project id is a uuid, and a secret scope or name matches ^[a-z][a-z0-9-]{0,62}$',
  ),
);

/** The refusal an old named-secret write address answers, naming the call that replaced it. */
export async function secretRouteMoved(
  c: Context,
  id: string,
  scope: string,
  name: string,
  asked: string,
) {
  const ref = secretRefOf(scope, name);
  const held = await namedSecretRow(id, scope, name);
  const door =
    c.req.method === 'PATCH'
      ? `${namedSecretMergeDoor(id, ref, held?.id)} { set }`
      : namedSecretWriteDoor(id, ref, held?.id);
  return refused(
    c,
    [
      {
        code: 'VARIABLE_SECRET_ROUTE_MOVED',
        path: '',
        detail: `${asked} was removed (ISS-2411): a named secret is an entry of the one variables route, keyed ${ref}. Send ${door}. Nothing was written.`,
      },
    ],
    'VARIABLE_SECRET_ROUTE_MOVED',
  );
}

variableSecretRoutes.on(
  ['PUT', 'PATCH'],
  '/:id/variables/secrets/:scope/:name',
  secretParam,
  requiresOnParam('project.read', 'id'),
  async (c) => {
    const { id, scope, name } = c.req.valid('param');
    return secretRouteMoved(
      c,
      id,
      scope,
      name,
      `${c.req.method} /api/projects/${id}/variables/secrets/${scope}/${name}`,
    );
  },
);
