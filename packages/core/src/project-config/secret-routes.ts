import { secretRefOf } from '@forge/contracts/project-config';
import { SUPPORT_OWNER_CREDENTIAL_SCOPE } from '@forge/contracts/support';
import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { VARIABLE_SECRET_SCOPE } from '../db/schema-project-variables.js';
import { refused } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { actingDeclarations } from './acting-secret-door.js';
import { actingSecretRoutes } from './acting-secret-routes.js';
import { projectOrgSecretRoutes } from './org-secret-routes.js';
import {
  actingSecretDoor,
  actingSecretElsewhere,
  SECRETS_LIST_SAYS,
  secretValueDoor,
  secretValueDoors,
  secretValueElsewhere,
} from './secret-value-door.js';
import { listTestingProfiles } from './service.js';
import { namedSecretRow } from './variables-store.js';

export const projectSecretRoutes = new Hono<{ Variables: AuthVars }>();

// the one door a secret declared for acting is read at, and the record of its reads (REQ-88)
projectSecretRoutes.route('/', actingSecretRoutes);
projectSecretRoutes.route('/', projectOrgSecretRoutes);

for (const path of ['/:id/secrets', '/:id/secrets/*', '/:id/test-credentials']) {
  projectSecretRoutes.use(path, requireAuth(), assertEmailVerified());
}

const NAME = /^[a-z][a-z0-9-]{0,62}$/;
const idParam = z.object({ id: z.uuid() });
const secretParam = z.object({
  id: z.uuid(),
  scope: z.string().regex(NAME),
  name: z.string().regex(NAME),
});

const paramOf = <T extends z.ZodType>(schema: T) =>
  zValidator(
    'param',
    schema,
    invalid(
      'invalid path: the project id is a uuid, and a profile id, secret scope or name matches ^[a-z][a-z0-9-]{0,62}$',
    ),
  );

const variablesDoor = (id: string) => `/api/projects/${id}/variables`;
const revealDoor = (id: string, variable: string) => `GET ${variablesDoor(id)}/${variable}/reveal`;
const MOVED_SAYS =
  'a project secret is a sensitive value of the one store project variables live in: it is listed at GET /api/projects/<id>/variables (with its ref and the doors its value is read at), written at PUT /api/projects/<id>/variables/secrets/<scope>/<name>, and revealed by a project admin at GET /api/projects/<id>/variables/<variable>/reveal, audited with who, when and from where.';
const successorHeader = (c: Context, id: string) => {
  c.header('Deprecation', 'true');
  c.header('Link', `<${variablesDoor(id)}>; rel="successor-version"`);
};

const READ = requiresOnParam('project.read', 'id');
const ADMIN = requiresOnParam('project.admin', 'id');

/** The owner's credential for a product is kept at its own door, which checks its shape (ISS-1013). */
const ownerScopeSays = (id: string, done: 'written' | 'removed') =>
  `\`${SUPPORT_OWNER_CREDENTIAL_SCOPE}\` holds the owner's credential a support room acts in a product with, and it is ${done} only at ${done === 'written' ? 'PUT' : 'DELETE'} /api/projects/${id}/support/owner-credentials/<support-api binding id>.`;

const reserved = (detail: string) => [
  { code: 'SECRET_SCOPE_RESERVED' as const, path: '/scope', detail },
];

projectSecretRoutes.get('/:id/secrets', paramOf(idParam), READ, noQuery, (c) => {
  const { id } = c.req.valid('param');
  successorHeader(c, id);
  c.header('Location', variablesDoor(id));
  return c.json(
    {
      code: 'SECRET_MOVED',
      moved: `GET /api/projects/${id}/secrets`,
      listAt: `GET ${variablesDoor(id)}`,
      says: `${MOVED_SAYS} ${SECRETS_LIST_SAYS}`,
    },
    308,
  );
});

projectSecretRoutes.get(
  '/:id/secrets/:scope/:name',
  paramOf(secretParam),
  READ,
  noQuery,
  async (c) => {
    const { id, scope, name } = c.req.valid('param');
    const ref = secretRefOf(scope, name);
    const [door] = secretValueDoors(await listTestingProfiles(id), ref);
    const asked = `GET /api/projects/${id}/secrets/${scope}/${name}`;
    const held = await namedSecretRow(id, scope, name);
    if (held) {
      c.header('Location', variablesDoor(id));
      c.header('Cache-Control', 'no-store');
      return c.json(
        {
          code: 'SECRET_MOVED',
          moved: asked,
          variable: held.id,
          revealAt: revealDoor(id, held.id),
          listAt: `GET ${variablesDoor(id)}`,
          valueAt: [
            ...secretValueDoors(await listTestingProfiles(id), ref),
            ...((await actingDeclarations(id)).some((a) => a.secret === ref)
              ? [actingSecretDoor(id, ref)]
              : []),
          ],
          says: `${ref} is a sensitive value now: a project admin reveals it at ${revealDoor(id, held.id)}, and a run or the project's master reads it at the door in valueAt. ${MOVED_SAYS}`,
        },
        308,
      );
    }
    if (!door && (await actingDeclarations(id)).some((a) => a.secret === ref)) {
      throw actingSecretElsewhere(asked, actingSecretDoor(id, ref));
    }
    throw secretValueElsewhere(asked, door ?? secretValueDoor('<profile naming it>', `ref=${ref}`));
  },
);

projectSecretRoutes.get('/:id/test-credentials', paramOf(idParam), READ, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  throw secretValueElsewhere(
    `GET /api/projects/${id}/test-credentials`,
    secretValueDoor('<profile>', 'actor=<actor>'),
  );
});

// the writes moved to the variables door (ISS-2321): the old path answers 308, which keeps the method
// and body, so a client that follows it writes what it meant to and one that does not reads where.
for (const method of ['put', 'patch'] as const) {
  projectSecretRoutes[method]('/:id/secrets/:scope/:name', paramOf(secretParam), ADMIN, (c) => {
    const { id, scope, name } = c.req.valid('param');
    const to = `${variablesDoor(id)}/secrets/${scope}/${name}`;
    const asked = `${method.toUpperCase()} /api/projects/${id}/secrets/${scope}/${name}`;
    successorHeader(c, id);
    c.header('Location', to);
    c.header('Cache-Control', 'no-store');
    return c.json(
      {
        code: 'SECRET_MOVED',
        moved: asked,
        writeAt: `${method.toUpperCase()} ${to}`,
        says: `${secretRefOf(scope, name)} is written at ${method.toUpperCase()} ${to} with the same body. Nothing was written here.`,
      },
      308,
    );
  });
}

// remove one secret (ISS-847), retired onto the variables door (ISS-2143): nothing calls this route
// (the web, the runner and the plugin remove no secret), and the variables door now holds what it
// checked, the owner-credential scope and the profile-in-use refusal. A held secret is answered 308
// with its variable and the version to delete against, which DELETE carries to that door as it is;
// the reserved scopes are refused here as before, and a secret not held is 404, never a 200
projectSecretRoutes.delete(
  '/:id/secrets/:scope/:name',
  paramOf(secretParam),
  ADMIN,
  noQuery,
  async (c) => {
    const { id, scope, name } = c.req.valid('param');
    if (scope === VARIABLE_SECRET_SCOPE) {
      return refused(
        c,
        reserved(
          `\`${VARIABLE_SECRET_SCOPE}\` holds the project's variable values and is removed only as a variable: DELETE /api/projects/${id}/variables/<variable id>.`,
        ),
        'CONFIG_REFUSED',
      );
    }
    if (scope === SUPPORT_OWNER_CREDENTIAL_SCOPE) {
      return refused(c, reserved(ownerScopeSays(id, 'removed')), 'CONFIG_REFUSED');
    }
    const held = await namedSecretRow(id, scope, name);
    if (!held) {
      throw new HTTPException(404, {
        message: `this project holds no secret ${secretRefOf(scope, name)}; GET /api/projects/${id}/variables lists the ones it holds`,
        cause: { code: 'SECRET_NOT_FOUND' },
      });
    }
    const to = `${variablesDoor(id)}/${held.id}?baseVersion=${held.version}`;
    successorHeader(c, id);
    c.header('Location', to);
    c.header('Cache-Control', 'no-store');
    return c.json(
      {
        code: 'SECRET_MOVED',
        moved: `DELETE /api/projects/${id}/secrets/${scope}/${name}`,
        variable: held.id,
        deleteAt: `DELETE ${to}`,
        says: `${secretRefOf(scope, name)} is removed at DELETE ${to}, against the version read: that door refuses it by name while a testing profile names it (SECRET_IN_USE) and records the removal in the variables audit. Nothing was removed here.`,
      },
      308,
    );
  },
);
