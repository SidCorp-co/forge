/**
 * ISS-827 — the env door on a project's Coolify binding, over REST beside deploy and logs: list the
 * variable names of an application the binding names (every value masked), set one, delete one.
 * Each declares `deploys.run` on the project, as the deploy act does: a production app's variable
 * names are an operator's read, not a viewer's. MCP carries no delivery tool; it names these routes
 * (`forge-door/retired.ts`).
 *
 * The value travels in the body only, never the path or the query, so the request log and the
 * token's act record (both name the path) never hold it.
 */

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { type AuthVars, restActor } from '../middleware/auth.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import {
  deleteCoolifyEnv,
  listCoolifyEnv,
  listCoolifyMounts,
  setCoolifyEnv,
  writeCoolifyMount,
} from '../release-batch/index.js';

type Routes = Hono<{ Variables: AuthVars }>;
type Answer = (c: Context, run: () => Promise<unknown>) => Promise<Response>;

/** A POSIX shell variable name: the shape an application's environment can hold. */
const envKey = z
  .string()
  .regex(
    /^[A-Za-z_][A-Za-z0-9_]*$/,
    'a variable name is letters, digits and _, not starting with a digit',
  )
  .max(255);

const scope = {
  integrationId: z.uuid().optional(),
  resourceUuid: z.string().min(1).max(200).optional(),
};

const envQuerySchema = z.object(scope).strict();

const envParamSchema = z.object({ projectId: z.string(), key: envKey });

/**
 * Exactly one of `value` and `fromVariable` (a variable key or a secret ref) is checked by the command, which refuses by name
 * (`COOLIFY_ENV_SOURCE_INVALID`) rather than answering a bare 400 (ISS-1547).
 */
const variableSource = z.union([
  envKey,
  z
    .string()
    .regex(
      /^secret:\/\/[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62}$/,
      'a stored secret is named secret://<scope>/<name>',
    ),
]);

const setBodySchema = z
  .object({
    ...scope,
    value: z.string().max(65_536).optional(),
    fromVariable: variableSource.optional(),
    /** REQ-167: another application one of the project's Coolify bindings names, and its key; core copies the value unseen. */
    fromApplication: z
      .object({
        integrationId: z.uuid().optional(),
        resourceUuid: z.string().min(1).max(200),
        key: envKey,
      })
      .strict()
      .optional(),
    environment: z.string().min(1).max(100).optional(),
    redeploy: z.boolean().optional(),
  })
  .strict();

/** The largest mount content one write carries: a configuration file, not a payload. */
const MOUNT_CONTENT_MAX = 1_048_576;

const mountBodySchema = z
  .object({
    ...scope,
    mountPath: z
      .string()
      .min(2)
      .max(1024)
      .regex(/^\//, 'a mount path is absolute inside the container, as /etc/app/server.yaml'),
    content: z.string().max(MOUNT_CONTENT_MAX),
    redeploy: z.boolean().optional(),
  })
  .strict();

const mountQuerySchema = z.object(scope).strict();

const deleteBodySchema = z.object({ ...scope, redeploy: z.boolean().optional() }).strict();

const PARAM = invalid('invalid path: /api/projects/<project id>/integrations/coolify/env/<KEY>');

const coolifyRun = requiresOnParam('deploys.run', 'projectId');

/** `answer` is coolify-routes.ts's: Coolify's own refusal named, never its answer body. */
export function registerCoolifyEnvRoutes(routes: Routes, answer: Answer): void {
  routes.get(
    '/:projectId/integrations/coolify/env',
    coolifyRun,
    zValidator('query', envQuerySchema),
    (c) =>
      answer(c, () =>
        listCoolifyEnv({ projectId: c.req.param('projectId'), ...c.req.valid('query') }),
      ),
  );
  routes.put(
    '/:projectId/integrations/coolify/env/:key',
    coolifyRun,
    zValidator('param', envParamSchema, PARAM),
    zValidator('json', setBodySchema),
    (c) => {
      const { projectId, key } = c.req.valid('param');
      return answer(c, () =>
        setCoolifyEnv({
          projectId,
          key,
          actorId: c.get('userId') ?? null,
          agency: restActor(c).agency,
          ...c.req.valid('json'),
        }),
      );
    },
  );
  routes.delete(
    '/:projectId/integrations/coolify/env/:key',
    coolifyRun,
    zValidator('param', envParamSchema, PARAM),
    zValidator('json', deleteBodySchema),
    (c) => {
      const { projectId, key } = c.req.valid('param');
      return answer(c, () =>
        deleteCoolifyEnv({
          projectId,
          key,
          actorId: c.get('userId') ?? null,
          ...c.req.valid('json'),
        }),
      );
    },
  );
  // REQ-167: an application's file mounts, read as path, size and digest, and one replaced; never the content back
  routes.get(
    '/:projectId/integrations/coolify/mounts',
    coolifyRun,
    zValidator('query', mountQuerySchema),
    (c) =>
      answer(c, () =>
        listCoolifyMounts({ projectId: c.req.param('projectId'), ...c.req.valid('query') }),
      ),
  );
  routes.put(
    '/:projectId/integrations/coolify/mounts',
    coolifyRun,
    zValidator('json', mountBodySchema),
    (c) =>
      answer(c, () =>
        writeCoolifyMount({
          projectId: c.req.param('projectId'),
          actorId: c.get('userId') ?? null,
          agency: restActor(c).agency,
          ...c.req.valid('json'),
        }),
      ),
  );
}
